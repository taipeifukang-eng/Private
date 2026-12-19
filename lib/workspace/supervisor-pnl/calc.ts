import { calendarDays, roundHalf } from './calendar';
import type {
  FixedOverride,
  HqMonth,
  PickSide,
  PnlSide,
  StoreMonthRow,
  SupMonth,
  TemplateValues,
} from './types';

/** 統一費用範本預設值（規格第 2 節 #6、#8、#9） */
export const DEFAULT_TEMPLATE: TemplateValues = {
  amortization: 98000,
  utilities: 20000,
  telecom: 3500,
  misc: 4000,
  tax_rate: 5,
  unit_pharmacist: 110000,
  unit_staff: 55000,
  unit_admin: 48500,
  unit_parttime: 21000,
  repair: null,
  marketing: null,
  entertainment: null,
  stationery: null,
};

/** 健保點值與毛利（規格第 2 節 #5） */
export const NH = { generalPoint: 150, chronicPoint: 850, generalGp: 70, chronicGp: 120 } as const;

/** 補齊範本（DB 沒有值或缺鍵時用預設） */
export function normalizeTemplate(v: Partial<TemplateValues> | null | undefined): TemplateValues {
  const out: TemplateValues = { ...DEFAULT_TEMPLATE };
  if (!v) return out;
  for (const k of Object.keys(DEFAULT_TEMPLATE) as Array<keyof TemplateValues>) {
    if (k in v && (v as Record<string, unknown>)[k] !== undefined) {
      (out as unknown as Record<string, unknown>)[k] = (v as Record<string, unknown>)[k];
    }
  }
  return out;
}

/** 標示用計數（單一店月為 0 或 1，彙總時相加） */
export interface Marks {
  /** 督導營業額暫估（沒有營業額也沒有毛利率，用總部毛利率推算） */
  estimated: number;
  /** 督導營業額推算（公式隱含毛利率） */
  derived: number;
  /** 租金沿用前月 */
  rentCarried: number;
  /** 租金缺漏 */
  rentMissing: number;
  /** 總部活動月 */
  event: number;
  /** 定案版：營業額未點選 */
  undecidedRevenue: number;
  /** 定案版：毛利額未點選 */
  undecidedGp: number;
  /** 範本科目有門市例外 */
  exception: number;
  /** 被點選為督導的格子，督導數字在點選後變更 */
  supChanged: number;
  /** 沒有督導資料 */
  noSup: number;
  /** 督導毛利額缺漏 */
  missingGp: number;
}

export const MARK_KEYS: Array<keyof Marks> = [
  'estimated',
  'derived',
  'rentCarried',
  'rentMissing',
  'event',
  'undecidedRevenue',
  'undecidedGp',
  'exception',
  'supChanged',
  'noSup',
  'missingGp',
];

/** 一格損益（單店單月，或加總後的季／年／區） */
export interface PnlLine {
  /** 店月數 */
  n: number;
  /** 不重複門市數、涵蓋月數（calcPeriod 填，單店單月為 1／1） */
  storeCount: number;
  monthCount: number;

  revenue: number;
  gp: number;
  oneOff: number;
  days: number;
  rxGeneral: number;
  rxChronic: number;
  hcPharmacist: number;
  hcStaff: number;
  hcAdmin: number;
  hcParttime: number;

  nhPoints: number;
  nhGp: number;
  opRevenue: number;
  opGp: number;

  payPharmacist: number;
  payStaff: number;
  payAdmin: number;
  payParttime: number;
  overtime: number;
  bonus: number;
  labor: number;

  rentHouse: number;
  rentOther: number;
  rent: number;

  amortization: number;
  utilities: number;
  telecom: number;
  repair: number;
  marketing: number;
  entertainment: number;
  stationery: number;
  misc: number;
  otherTotal: number;

  expenses: number;
  net: number;
  tax: number;
  after: number;

  // 比率（由 finishLine 依加總後的金額重算；分母為 0 時是 null）
  gpMargin: number | null;
  opGpMargin: number | null;
  daily: number | null;
  expenseRate: number | null;
  netRate: number | null;

  marks: Marks;
}

/** 可直接相加的欄位 */
export const ADDITIVE_KEYS = [
  'revenue',
  'gp',
  'oneOff',
  'days',
  'rxGeneral',
  'rxChronic',
  'hcPharmacist',
  'hcStaff',
  'hcAdmin',
  'hcParttime',
  'nhPoints',
  'nhGp',
  'opRevenue',
  'opGp',
  'payPharmacist',
  'payStaff',
  'payAdmin',
  'payParttime',
  'overtime',
  'bonus',
  'labor',
  'rentHouse',
  'rentOther',
  'rent',
  'amortization',
  'utilities',
  'telecom',
  'repair',
  'marketing',
  'entertainment',
  'stationery',
  'misc',
  'otherTotal',
  'expenses',
  'net',
  'tax',
  'after',
] as const;
export type AdditiveKey = (typeof ADDITIVE_KEYS)[number];

function zeroMarks(): Marks {
  return {
    estimated: 0,
    derived: 0,
    rentCarried: 0,
    rentMissing: 0,
    event: 0,
    undecidedRevenue: 0,
    undecidedGp: 0,
    exception: 0,
    supChanged: 0,
    noSup: 0,
    missingGp: 0,
  };
}

export function emptyLine(): PnlLine {
  const o = {
    n: 0,
    storeCount: 0,
    monthCount: 0,
    gpMargin: null,
    opGpMargin: null,
    daily: null,
    expenseRate: null,
    netRate: null,
    marks: zeroMarks(),
  } as unknown as PnlLine;
  for (const k of ADDITIVE_KEYS) (o as unknown as Record<string, number>)[k] = 0;
  return o;
}

const div = (a: number, b: number): number | null => (b !== 0 && Number.isFinite(b) ? a / b : null);

/** 依加總後的金額重算比率 */
export function finishLine(l: PnlLine): PnlLine {
  l.gpMargin = div(l.gp, l.revenue);
  l.opGpMargin = div(l.opGp, l.opRevenue);
  // 單店單月：日均不含一次性加項（與檔內日均、總部日均同口徑）；季／年／區仍是 毛利額 ÷ 天數
  l.daily = div(l.n === 1 ? l.gp - l.oneOff : l.gp, l.days);
  l.expenseRate = div(l.expenses, l.opRevenue);
  l.netRate = div(l.net, l.opRevenue);
  return l;
}

/** 多格相加（金額相加、比率重算、天數相加、標示計數相加） */
export function sumLines(lines: Array<PnlLine | null | undefined>): PnlLine {
  const out = emptyLine();
  for (const l of lines) {
    if (!l) continue;
    out.n += l.n;
    out.storeCount += l.storeCount;
    out.monthCount += l.monthCount;
    for (const k of ADDITIVE_KEYS) out[k] += l[k];
    for (const k of MARK_KEYS) out.marks[k] += l.marks[k];
  }
  return finishLine(out);
}

/* ------------------------------------------------------------------ */
/* 天數與開幕月                                                         */
/* ------------------------------------------------------------------ */

function openingParts(hq: HqMonth | null): { y: number; m: number; d: number } | null {
  const s = hq?.opening_date;
  if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  return { y: Number(s.slice(0, 4)), m: Number(s.slice(5, 7)), d: Number(s.slice(8, 10)) };
}

/** 該店該月要不要顯示：開幕前月份不顯示（開店日在目標年度之後則整年不顯示）。 */
export function isMonthVisible(hq: HqMonth | null, year: number, month: number): boolean {
  const o = openingParts(hq);
  if (!o) return true;
  if (o.y > year) return false;
  if (o.y === year && month < o.m) return false;
  return true;
}

/**
 * 營業天數 D：總部 JSON 的天數；開幕當月只算開幕日之後（D × (日曆天數 − 開幕日 + 1) ÷ 日曆天數，四捨五入到 0.5）。
 * 沒有總部資料時退回督導檔內天數，再退回日曆天數。
 */
export function effectiveDays(
  hq: HqMonth | null,
  year: number,
  month: number,
  supFileDays?: number | null,
): number {
  if (!hq) return supFileDays != null && supFileDays > 0 ? supFileDays : calendarDays(year, month);
  const md = hq.days;
  const o = openingParts(hq);
  if (o && o.y === year && o.m === month) {
    const cal = calendarDays(year, month);
    return roundHalf((md * (cal - o.d + 1)) / cal);
  }
  return md;
}

/* ------------------------------------------------------------------ */
/* 總部                                                                 */
/* ------------------------------------------------------------------ */

/** 總部營收毛利額 = 日均 × D（不加活動） */
export function hqGp(hq: HqMonth, days: number): number {
  return hq.daily_gp * days;
}

/**
 * 總部營收營業額 = mt×D÷gm + (R − mt×md÷gm)；D = md 時恰為 R。
 * 毛利率 gm <= 0 時退回 R × D ÷ md。
 */
export function hqRevenue(hq: HqMonth, days: number): number {
  const gm = hq.gross_margin_pct / 100;
  if (!(gm > 0)) return hq.days > 0 ? (hq.revenue_json * days) / hq.days : hq.revenue_json;
  return (hq.daily_gp * days) / gm + (hq.revenue_json - (hq.daily_gp * hq.days) / gm);
}

/** 總部活動月旗標 */
export function hqHasEvent(hq: HqMonth | null): boolean {
  return !!hq && hq.event_revenue > 0;
}

/* ------------------------------------------------------------------ */
/* 督導與定案                                                           */
/* ------------------------------------------------------------------ */

/** 督導資料套上 manual 覆蓋；兩者都沒有回 null */
export function effectiveSup(sup: SupMonth | null, manual: Partial<SupMonth> | null): SupMonth | null {
  if (!sup && !manual) return null;
  const base = (sup ?? {}) as SupMonth;
  const merged: SupMonth = { ...base };
  if (manual) {
    for (const [k, v] of Object.entries(manual)) {
      if (v !== undefined) (merged as unknown as Record<string, unknown>)[k] = v;
    }
    // 手動補改營業額但沒指定來源時，視為檔案數字
    if (manual.revenue_file != null && manual.revenue_source === undefined) merged.revenue_source = 'file';
  }
  return merged;
}

interface SupAmounts {
  revenue: number;
  gp: number;
  oneOff: number;
  estimated: boolean;
  derived: boolean;
  missingGp: boolean;
}

/** 系統內補改（manual）造成的計算語意：補改值優先、補改營業額視為當月絕對值 */
interface ManualHints {
  /** 補改了檔內毛利額且沒補改日均：毛利額改由補改的檔內毛利額反推 */
  gpFromFile: boolean;
  /** 補改了檔內營業額：視為當月絕對值，不再依天數縮放 */
  absoluteRevenue: boolean;
  /** 補改了隱含毛利率（且沒補改營業額）：營業額改由 毛利額 ÷ 隱含毛利率，來源視為推算 */
  impliedMargin: boolean;
  /** 補改了日均或檔內毛利額（且沒補改營業額）：推算型營業額跟著毛利額變 */
  gpChanged: boolean;
  /** 補改了日均：視為有日均來源 */
  manualDaily: boolean;
}

const NO_HINT: ManualHints = { gpFromFile: false, absoluteRevenue: false, impliedMargin: false, gpChanged: false, manualDaily: false };

function manualHints(m: Partial<SupMonth> | null | undefined): ManualHints {
  if (!m) return NO_HINT;
  const has = (v: unknown) => v !== undefined && v !== null;
  return {
    gpFromFile: has(m.gp_file) && !has(m.daily_gp),
    absoluteRevenue: has(m.revenue_file),
    impliedMargin: !has(m.revenue_file) && has(m.implied_margin),
    gpChanged: !has(m.revenue_file) && (has(m.daily_gp) || has(m.gp_file)),
    manualDaily: has(m.daily_gp),
  };
}

function supRevenueGp(
  s: SupMonth,
  hq: HqMonth | null,
  days: number,
  hint: ManualHints = NO_HINT,
): SupAmounts {
  const oneOff = s.one_off ?? 0;
  let daily = hint.gpFromFile ? null : s.daily_gp;
  const fileDays = s.file_days != null && s.file_days > 0 ? s.file_days : null;
  let missingGp = false;
  // 只填整月毛利額（任何日均來源都沒有）：毛利額、營業額都直接用檔內整月值，不依 D 縮放
  // 解析器在「只有毛利額」時會反推出 daily_gp 並標 GP_ONLY；該反推值不算日均來源。補改日均（manualDaily）才算。
  const wholeMonth =
    s.gp_file != null && !hint.manualDaily && (s.daily_gp == null || (s.issues ?? []).includes('GP_ONLY'));
  if (daily == null && !wholeMonth) {
    if (s.gp_file != null && fileDays) daily = (s.gp_file - oneOff) / fileDays;
  }
  let gp = 0;
  if (wholeMonth) gp = s.gp_file as number;
  else if (daily != null) gp = daily * days + oneOff;
  else if (oneOff !== 0) gp = oneOff;
  else missingGp = true;

  let revenue = 0;
  let estimated = false;
  let derived = false;
  const impliedOk = s.implied_margin != null && s.implied_margin > 0;
  // 補改隱含毛利率：不論原本來源一律視為推算；補改日均／檔內毛利額：推算型營業額跟著毛利額變
  const useImplied = impliedOk && (hint.impliedMargin || (hint.gpChanged && s.revenue_source === 'derived'));
  if (wholeMonth && !useImplied && s.revenue_source === 'derived' && impliedOk) {
    // 整月毛利額店月的推算營業額：用未縮放的整月毛利額 ÷ 隱含毛利率
    revenue = gp / (s.implied_margin as number);
    derived = true;
  } else if (!useImplied && s.revenue_file != null && s.revenue_file > 0) {
    revenue = fileDays && !hint.absoluteRevenue && !wholeMonth ? (s.revenue_file * days) / fileDays : s.revenue_file;
    derived = s.revenue_source === 'derived';
  } else if (impliedOk && (useImplied || s.revenue_source === 'derived')) {
    revenue = gp / (s.implied_margin as number);
    derived = true;
  } else {
    const gm = hq ? hq.gross_margin_pct / 100 : 0;
    revenue = gm > 0 ? gp / gm : 0;
    estimated = true;
  }
  return { revenue, gp, oneOff, estimated, derived, missingGp };
}

export interface CalcContext {
  year: number;
  template: TemplateValues;
}

const n0 = (v: number | null | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** 一格損益的共同計算：給定營業額、毛利額後，算出其餘全部科目 */
function fillLine(
  line: PnlLine,
  rev: number,
  gp: number,
  s: SupMonth,
  override: FixedOverride | null,
  tpl: TemplateValues,
): void {
  line.revenue = rev;
  line.gp = gp;
  line.rxGeneral = n0(s.rx_general);
  line.rxChronic = n0(s.rx_chronic);
  line.hcPharmacist = n0(s.hc_pharmacist);
  line.hcStaff = n0(s.hc_staff);
  line.hcAdmin = n0(s.hc_admin);
  line.hcParttime = n0(s.hc_parttime);

  line.nhPoints = line.rxGeneral * NH.generalPoint + line.rxChronic * NH.chronicPoint;
  line.nhGp = line.rxGeneral * NH.generalGp + line.rxChronic * NH.chronicGp;
  line.opRevenue = rev + line.nhPoints;
  line.opGp = gp + line.nhGp;

  line.payPharmacist = line.hcPharmacist * tpl.unit_pharmacist;
  line.payStaff = line.hcStaff * tpl.unit_staff;
  line.payAdmin = line.hcAdmin * tpl.unit_admin;
  line.payParttime = line.hcParttime * tpl.unit_parttime;
  line.overtime = n0(s.overtime);
  line.bonus = n0(s.bonus);
  line.labor =
    line.payPharmacist + line.payStaff + line.payAdmin + line.payParttime + line.overtime + line.bonus;

  line.rentHouse = n0(s.rent_house);
  line.rentOther = n0(s.rent_other);
  line.rent = line.rentHouse + line.rentOther;

  const ov = override ?? {};
  line.amortization = n0(ov.amortization ?? tpl.amortization);
  line.utilities = n0(ov.utilities ?? tpl.utilities);
  line.telecom = n0(ov.telecom ?? tpl.telecom);
  line.misc = n0(ov.misc ?? tpl.misc);
  line.repair = n0(ov.repair ?? s.repair ?? tpl.repair);
  line.marketing = n0(ov.marketing ?? s.marketing ?? tpl.marketing);
  line.entertainment = n0(ov.entertainment ?? s.entertainment ?? tpl.entertainment);
  line.stationery = n0(ov.stationery ?? s.stationery ?? tpl.stationery);
  line.otherTotal =
    line.amortization +
    line.utilities +
    line.telecom +
    line.misc +
    line.repair +
    line.marketing +
    line.entertainment +
    line.stationery;

  line.expenses = line.labor + line.rent + line.otherTotal;
  line.net = line.opGp - line.expenses;
  line.tax = (gp * tpl.tax_rate) / 100;
  line.after = line.net - line.tax;

  if (s.rent_source === 'carried') line.marks.rentCarried = 1;
  else if (s.rent_source === 'missing') line.marks.rentMissing = 1;
  // 例外：個別門市填了且與範本值不同才算（填成與範本相同不算例外）
  if (
    override &&
    Object.entries(override).some(
      ([k, v]) => v !== null && v !== undefined && v !== (tpl as unknown as Record<string, number | null | undefined>)[k],
    )
  )
    line.marks.exception = 1;
}

function baseLine(): PnlLine {
  const l = emptyLine();
  l.n = 1;
  l.storeCount = 1;
  l.monthCount = 1;
  return l;
}

/** 單店單月算一格。開幕前月份回 null（不顯示）。side：hq 總部、sup 督導、final 定案。 */
export function calcStoreMonth(row: StoreMonthRow, side: PnlSide, ctx: CalcContext): PnlLine | null {
  const month = row.month;
  const hq = row.hq ?? null;
  if (!isMonthVisible(hq, ctx.year, month)) return null;
  const sup = effectiveSup(row.sup ?? null, row.manual ?? null);

  if (side === 'hq') {
    if (!hq) return null;
    const l = baseLine();
    const d = effectiveDays(hq, ctx.year, month);
    l.days = d;
    l.gp = hqGp(hq, d);
    l.revenue = hqRevenue(hq, d);
    l.marks.event = hqHasEvent(hq) ? 1 : 0;
    return finishLine(l);
  }

  const l = baseLine();
  const days = effectiveDays(hq, ctx.year, month, sup?.file_days ?? null);
  l.days = days;
  l.marks.event = hqHasEvent(hq) ? 1 : 0;

  let supAmt: SupAmounts | null = null;
  if (sup) supAmt = supRevenueGp(sup, hq, days, manualHints(row.manual));
  const tpl = ctx.template;

  let rev = supAmt?.revenue ?? 0;
  let gp = supAmt?.gp ?? 0;
  if (side === 'final') {
    const hqRev = hq ? hqRevenue(hq, days) : null;
    const hqG = hq ? hqGp(hq, days) : null;
    if (row.pick_revenue === 'hq' && hqRev != null) rev = hqRev;
    else if (!supAmt && hqRev != null) rev = hqRev;
    if (row.pick_gp === 'hq' && hqG != null) gp = hqG;
    else if (!supAmt && hqG != null) gp = hqG;
    if (!row.pick_revenue) l.marks.undecidedRevenue = 1;
    if (!row.pick_gp) l.marks.undecidedGp = 1;
    if (row.sup_changed_after_pick && (row.pick_revenue === 'sup' || row.pick_gp === 'sup')) l.marks.supChanged = 1;
  } else if (row.sup_changed_after_pick && (row.pick_revenue === 'sup' || row.pick_gp === 'sup')) {
    l.marks.supChanged = 1;
  }

  if (!sup || !supAmt) {
    // 沒有督導資料：費用類科目全部不算，只留定案可能用到的總部營業額／毛利額
    l.marks.noSup = 1;
    // 督導欄沒有資料的店月不計天數，免得稀釋區小計的日均毛利
    if (side !== 'final') l.days = 0;
    l.revenue = rev;
    l.gp = gp;
    l.opRevenue = rev;
    l.opGp = gp;
    l.tax = (gp * tpl.tax_rate) / 100;
    l.net = gp;
    l.after = l.net - l.tax;
    return finishLine(l);
  }

  l.oneOff = side === 'final' && row.pick_gp === 'hq' ? 0 : supAmt.oneOff;
  if (supAmt.estimated) l.marks.estimated = side === 'final' && row.pick_revenue === 'hq' ? 0 : 1;
  if (supAmt.derived) l.marks.derived = side === 'final' && row.pick_revenue === 'hq' ? 0 : 1;
  if (supAmt.missingGp && !(side === 'final' && row.pick_gp === 'hq')) l.marks.missingGp = 1;
  fillLine(l, rev, gp, sup, row.fixed_override ?? null, tpl);
  return finishLine(l);
}

/** 一組店月（可跨店、跨月）的加總。回傳的 storeCount、monthCount 為不重複值。 */
export function calcPeriod(rows: StoreMonthRow[], side: PnlSide, ctx: CalcContext): PnlLine {
  const lines: PnlLine[] = [];
  const stores = new Set<string>();
  const months = new Set<number>();
  for (const r of rows) {
    const l = calcStoreMonth(r, side, ctx);
    if (!l) continue;
    lines.push(l);
    stores.add(r.store_id);
    months.add(r.month);
  }
  const out = sumLines(lines);
  out.storeCount = stores.size;
  out.monthCount = months.size;
  return out;
}

/** 季別（1～4）對應的月份 */
export function quarterMonths(q: number): number[] {
  const s = (q - 1) * 3 + 1;
  return [s, s + 1, s + 2];
}
export const ALL_MONTHS: number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/** 依店與月份篩選列後加總；storeIds 省略＝全部門市 */
export function calcSelection(
  rows: StoreMonthRow[],
  side: PnlSide,
  ctx: CalcContext,
  sel: { storeIds?: string[] | null; months?: number[] | null },
): PnlLine {
  const ids = sel.storeIds ? new Set(sel.storeIds) : null;
  const ms = sel.months ? new Set(sel.months) : null;
  return calcPeriod(
    rows.filter((r) => (!ids || ids.has(r.store_id)) && (!ms || ms.has(r.month))),
    side,
    ctx,
  );
}

/* ------------------------------------------------------------------ */
/* 定案進度與點選                                                       */
/* ------------------------------------------------------------------ */

export type PickItem = 'revenue' | 'gp';
export interface PickCell {
  store_id: string;
  month: number;
  item: PickItem;
}

export interface PickableCell extends PickCell {
  picked: PickSide | null;
  /** 這個店月有沒有總部資料／督導資料（沒有那一側就不能選那一側） */
  hasHq: boolean;
  hasSup: boolean;
  /** 督導數字在點選之後又變了（要重新點選確認） */
  supChanged: boolean;
}

/** 這一格能不能選這一側：該側要有資料 */
export const cellHasSide = (c: PickableCell, side: PickSide): boolean => (side === 'hq' ? c.hasHq : c.hasSup);

/** 範圍內「要點選的格子」：每個可見店月有營業額、毛利額兩格；沒有任何資料來源的店月不算 */
export function pickableCells(
  rows: StoreMonthRow[],
  year: number,
  sel: { storeIds?: string[] | null; months?: number[] | null } = {},
): PickableCell[] {
  const ids = sel.storeIds ? new Set(sel.storeIds) : null;
  const ms = sel.months ? new Set(sel.months) : null;
  const out: PickableCell[] = [];
  for (const r of rows) {
    if (ids && !ids.has(r.store_id)) continue;
    if (ms && !ms.has(r.month)) continue;
    if (!r.hq && !r.sup && !r.manual) continue;
    if (!isMonthVisible(r.hq ?? null, year, r.month)) continue;
    const side = { hasHq: !!r.hq, hasSup: !!(r.sup || r.manual), supChanged: !!r.sup_changed_after_pick };
    out.push({ store_id: r.store_id, month: r.month, item: 'revenue', picked: r.pick_revenue ?? null, ...side });
    out.push({ store_id: r.store_id, month: r.month, item: 'gp', picked: r.pick_gp ?? null, ...side });
  }
  return out;
}

export interface ProgressStats {
  total: number;
  done: number;
  undecided: number;
  hq: number;
  sup: number;
}

/** 定案進度統計 */
export function progressStats(
  rows: StoreMonthRow[],
  year: number,
  sel: { storeIds?: string[] | null; months?: number[] | null } = {},
): ProgressStats {
  const cells = pickableCells(rows, year, sel);
  let done = 0;
  let hq = 0;
  let sup = 0;
  for (const c of cells) {
    if (c.picked) done++;
    if (c.picked === 'hq') hq++;
    if (c.picked === 'sup') sup++;
  }
  return { total: cells.length, done, undecided: cells.length - done, hq, sup };
}

/** 鎖定前提醒用：未點選的格子清單 */
export function listUndecided(
  rows: StoreMonthRow[],
  year: number,
  sel: { storeIds?: string[] | null; months?: number[] | null } = {},
): PickCell[] {
  return pickableCells(rows, year, sel)
    .filter((c) => !c.picked)
    .map(({ store_id, month, item }) => ({ store_id, month, item }));
}

export interface PickOp {
  type: 'pick';
  store_id: string;
  month: number;
  key: 'pick_revenue' | 'pick_gp';
  value: PickSide | null;
}

/**
 * 點選一格或一批格子（對照 mock 的 setSel）：範圍內全部已經是該側 → 全部取消；否則全部設成該側。
 * 回傳要送出的 pick 操作。
 */
export function planPickToggle(
  rows: StoreMonthRow[],
  year: number,
  sel: { storeIds?: string[] | null; months?: number[] | null },
  item: PickItem,
  side: PickSide,
): PickOp[] {
  // 只處理有該側資料的店月：沒有總部資料的店月不能寫成採總部，反之亦然
  const cells = pickableCells(rows, year, sel).filter((c) => c.item === item && cellHasSide(c, side));
  if (cells.length === 0) return [];
  const allOn = cells.every((c) => c.picked === side);
  const key = item === 'revenue' ? 'pick_revenue' : 'pick_gp';
  return cells.map((c) => ({
    type: 'pick' as const,
    store_id: c.store_id,
    month: c.month,
    key,
    value: allOn ? null : side,
  }));
}

/** 批次：範圍內營業額與毛利額一起設成 hq／sup，或清除（side = null） */
export function planBulkPick(
  rows: StoreMonthRow[],
  year: number,
  sel: { storeIds?: string[] | null; months?: number[] | null },
  side: PickSide | null,
): PickOp[] {
  const out: PickOp[] = [];
  for (const c of pickableCells(rows, year, sel)) {
    if (side && !cellHasSide(c, side)) continue;
    // 已是同一側就略過；但督導數字已變更的格子要讓使用者能重新確認
    if (c.picked === side && !(side === 'sup' && c.supChanged)) continue;
    out.push({
      type: 'pick',
      store_id: c.store_id,
      month: c.month,
      key: c.item === 'revenue' ? 'pick_revenue' : 'pick_gp',
      value: side,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 鎖定快照                                                             */
/* ------------------------------------------------------------------ */

export interface SnapshotStoreInfo {
  id: string;
  code?: string | null;
  shortName: string;
  supervisorName: string | null;
}

export interface LockSnapshot {
  version: 1;
  year: number;
  template: TemplateValues;
  undecided_count: number;
  stores: Array<{
    store_id: string;
    code: string | null;
    short_name: string;
    supervisor_name: string | null;
    months: Record<
      number,
      { pick_revenue: PickSide | null; pick_gp: PickSide | null; final: Record<string, number | null> }
    >;
  }>;
}

const SNAPSHOT_KEYS: Array<AdditiveKey | 'gpMargin' | 'opGpMargin' | 'daily' | 'expenseRate' | 'netRate'> = [
  ...ADDITIVE_KEYS,
  'gpMargin',
  'opGpMargin',
  'daily',
  'expenseRate',
  'netRate',
];

const RATIO_KEYS = new Set<string>(['gpMargin', 'opGpMargin', 'expenseRate', 'netRate']);
/** 金額與日均留 2 位小數，比率留 6 位 */
const roundSnap = (k: string, v: number | null): number | null => {
  if (v == null) return null;
  const f = RATIO_KEYS.has(k) ? 1e6 : 100;
  return Math.round(v * f) / f;
};

/**
 * 鎖定快照：每店每月定案損益全部科目、點選結果、督導名稱與範本值。
 * 未點選的格子以督導值定案（與 calcStoreMonth('final') 一致）。伺服器端鎖定時用本函式重算，不信任前端。
 */
export function buildLockSnapshot(args: {
  year: number;
  template: TemplateValues;
  stores: SnapshotStoreInfo[];
  rows: StoreMonthRow[];
}): LockSnapshot {
  const ctx: CalcContext = { year: args.year, template: args.template };
  const byStore = new Map<string, StoreMonthRow[]>();
  for (const r of args.rows) {
    const list = byStore.get(r.store_id) ?? [];
    list.push(r);
    byStore.set(r.store_id, list);
  }
  const snap: LockSnapshot = {
    version: 1,
    year: args.year,
    template: args.template,
    undecided_count: listUndecided(args.rows, args.year).length,
    stores: [],
  };
  for (const st of args.stores) {
    const rows = (byStore.get(st.id) ?? []).slice().sort((a, b) => a.month - b.month);
    if (rows.length === 0) continue;
    const months: LockSnapshot['stores'][number]['months'] = {};
    for (const r of rows) {
      const l = calcStoreMonth(r, 'final', ctx);
      if (!l) continue;
      const fin: Record<string, number | null> = {};
      for (const k of SNAPSHOT_KEYS) fin[k] = roundSnap(k, l[k]);
      months[r.month] = { pick_revenue: r.pick_revenue ?? null, pick_gp: r.pick_gp ?? null, final: fin };
    }
    if (Object.keys(months).length === 0) continue;
    snap.stores.push({
      store_id: st.id,
      code: st.code ?? null,
      short_name: st.shortName,
      supervisor_name: st.supervisorName,
      months,
    });
  }
  return snap;
}
