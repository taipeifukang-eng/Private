import type { PnlLine } from './calc';
import type { PnlSide } from './types';

/**
 * 損益表科目列定義（順序、樣式照模擬頁 AC 陣列，另加「一次性加項」列在毛利額下方）。
 * 前端依 kind 套樣式、依 fmt 格式化；hq 欄只有 hqKey 不為 null 的列才有值；pick 表示該列可點選採用總部／督導（只有營收毛利額與營收毛利率；營業額不可點，一律反推）。
 */
export type RowKind = 'sec' | 'ind' | 'tot' | 'ratio' | 'muted';
export type RowFmt = 'amount' | 'ratio' | 'days' | 'daily' | 'count' | 'headcount';

export interface PnlRowDef {
  id: string;
  kind: RowKind;
  label: string;
  /** PnlLine 的欄位；sec 列沒有 */
  key?: keyof PnlLine;
  fmt?: RowFmt;
  /** 總部欄是否有值（● 列） */
  hq?: boolean;
  /** 可點選：毛利額（gp）／營收毛利率（margin，對應資料庫欄位 pick_revenue） */
  pick?: 'margin' | 'gp';
  /** 比率顯示的小數位數（預設 1） */
  digits?: number;
  /** 特殊列：採用後營業額（反推）與採用後比率列（帶 key／fmt），只在對照版顯示，每店兩欄合併 */
  special?: 'adopted';
  /** 屬於統一費用範本（淡黃底；可有門市例外） */
  template?: boolean;
  /** 範本中暫時空白的科目：值為 0 時顯示「空白」 */
  blankWhenZero?: boolean;
  /** 差異欄（督導 − 總部）要顯示的列 */
  diff?: boolean;
  /** 人數列：由四個 hc 欄位組成「藥師／非藥師／行政／工讀」 */
  composite?: 'headcount';
}

export const PNL_ROWS: PnlRowDef[] = [
  { id: 'sec-revenue', kind: 'sec', label: '營業收入' },
  { id: 'revenue', kind: 'ind', label: '營收營業額', key: 'revenue', fmt: 'amount', hq: true, diff: true },
  { id: 'adopted', kind: 'ind', label: '採用後營業額（反推）', fmt: 'amount', special: 'adopted' },
  { id: 'nhPoints', kind: 'ind', label: '健保處方點值', key: 'nhPoints', fmt: 'amount' },
  { id: 'opRevenue', kind: 'tot', label: '營業收入合計', key: 'opRevenue', fmt: 'amount' },
  { id: 'adoptedOpRevenue', kind: 'ind', label: '採用後營業收入合計', key: 'opRevenue', fmt: 'amount', special: 'adopted' },

  { id: 'sec-gp', kind: 'sec', label: '營業毛利' },
  { id: 'daily', kind: 'muted', label: '日均毛利', key: 'daily', fmt: 'daily', hq: true, diff: true },
  { id: 'gp', kind: 'ind', label: '營收毛利額', key: 'gp', fmt: 'amount', hq: true, pick: 'gp', diff: true },
  { id: 'oneOff', kind: 'ind', label: '一次性加項（已含在毛利額內）', key: 'oneOff', fmt: 'amount' },
  { id: 'gpMargin', kind: 'ratio', label: '營收毛利率', key: 'gpMargin', fmt: 'ratio', digits: 2, hq: true, pick: 'margin', diff: true },
  { id: 'nhGp', kind: 'ind', label: '健保毛利（一般×70＋慢×120）', key: 'nhGp', fmt: 'amount' },
  { id: 'opGp', kind: 'tot', label: '營業毛利合計', key: 'opGp', fmt: 'amount' },
  { id: 'adoptedOpGp', kind: 'ind', label: '採用後營業毛利合計', key: 'opGp', fmt: 'amount', special: 'adopted' },
  { id: 'opGpMargin', kind: 'ratio', label: '營業毛利率（含健保）', key: 'opGpMargin', fmt: 'ratio' },
  { id: 'adoptedOpGpMargin', kind: 'ind', label: '採用後營業毛利率（含健保）', key: 'opGpMargin', fmt: 'ratio', special: 'adopted' },
  { id: 'expenseRateGp', kind: 'ratio', label: '費用率（÷營業收入合計）', key: 'expenseRate', fmt: 'ratio' },
  { id: 'adoptedExpenseRate', kind: 'ind', label: '採用後費用率', key: 'expenseRate', fmt: 'ratio', special: 'adopted' },
  { id: 'netRateGp', kind: 'ratio', label: '營業淨利率', key: 'netRate', fmt: 'ratio' },
  { id: 'adoptedNetRate', kind: 'ind', label: '採用後營業淨利率', key: 'netRate', fmt: 'ratio', special: 'adopted' },

  { id: 'sec-volume', kind: 'sec', label: '營運量' },
  { id: 'days', kind: 'muted', label: '營業天數（總部設定）', key: 'days', fmt: 'days', hq: true, diff: true },
  { id: 'rxGeneral', kind: 'muted', label: '處方箋－一般（張）', key: 'rxGeneral', fmt: 'count' },
  { id: 'rxChronic', kind: 'muted', label: '處方箋－慢箋（張）', key: 'rxChronic', fmt: 'count' },

  { id: 'sec-labor', kind: 'sec', label: '用人費用' },
  { id: 'headcount', kind: 'muted', label: '人數：藥師／非藥師／行政／工讀', fmt: 'headcount', composite: 'headcount' },
  { id: 'payPharmacist', kind: 'ind', label: '藥師', key: 'payPharmacist', fmt: 'amount' },
  { id: 'payStaff', kind: 'ind', label: '非藥師', key: 'payStaff', fmt: 'amount' },
  { id: 'payAdmin', kind: 'ind', label: '行政', key: 'payAdmin', fmt: 'amount' },
  { id: 'payParttime', kind: 'ind', label: '工讀生', key: 'payParttime', fmt: 'amount' },
  { id: 'overtime', kind: 'ind', label: '加班費', key: 'overtime', fmt: 'amount' },
  { id: 'bonus', kind: 'ind', label: '獎金', key: 'bonus', fmt: 'amount' },
  { id: 'labor', kind: 'tot', label: '用人費用小計', key: 'labor', fmt: 'amount' },

  { id: 'sec-rent', kind: 'sec', label: '租金成本' },
  { id: 'rentHouse', kind: 'ind', label: '房屋租金（含稅）', key: 'rentHouse', fmt: 'amount' },
  { id: 'rentOther', kind: 'ind', label: '管理費', key: 'rentOther', fmt: 'amount' },
  { id: 'rent', kind: 'tot', label: '租金小計', key: 'rent', fmt: 'amount' },

  { id: 'sec-other', kind: 'sec', label: '其他費用（統一範本）' },
  { id: 'amortization', kind: 'ind', label: '各項攤提', key: 'amortization', fmt: 'amount', template: true },
  { id: 'utilities', kind: 'ind', label: '水電費用', key: 'utilities', fmt: 'amount', template: true },
  { id: 'telecom', kind: 'ind', label: '電信網路', key: 'telecom', fmt: 'amount', template: true },
  { id: 'repair', kind: 'ind', label: '修繕費', key: 'repair', fmt: 'amount', template: true, blankWhenZero: true },
  { id: 'marketing', kind: 'ind', label: '行銷費', key: 'marketing', fmt: 'amount', template: true, blankWhenZero: true },
  { id: 'entertainment', kind: 'ind', label: '交際費', key: 'entertainment', fmt: 'amount', template: true, blankWhenZero: true },
  { id: 'stationery', kind: 'ind', label: '文具用品', key: 'stationery', fmt: 'amount', template: true, blankWhenZero: true },
  { id: 'misc', kind: 'ind', label: '雜項費用', key: 'misc', fmt: 'amount', template: true },

  { id: 'expenses', kind: 'tot', label: '營業費用合計', key: 'expenses', fmt: 'amount' },
  { id: 'expenseRate', kind: 'ratio', label: '費用率（÷營業收入合計）', key: 'expenseRate', fmt: 'ratio' },
  { id: 'net', kind: 'tot', label: '營業淨利', key: 'net', fmt: 'amount' },
  { id: 'adoptedNet', kind: 'ind', label: '採用後營業淨利', key: 'net', fmt: 'amount', special: 'adopted' },
  { id: 'netRate', kind: 'ratio', label: '營業淨利率', key: 'netRate', fmt: 'ratio' },
  { id: 'tax', kind: 'ind', label: '營業稅／所得稅（營收毛利額×稅率）', key: 'tax', fmt: 'amount' },
  { id: 'adoptedTax', kind: 'ind', label: '採用後營業稅／所得稅', key: 'tax', fmt: 'amount', special: 'adopted' },
  { id: 'after', kind: 'tot', label: '稅後損益', key: 'after', fmt: 'amount' },
  { id: 'adoptedAfter', kind: 'ind', label: '採用後稅後損益', key: 'after', fmt: 'amount', special: 'adopted' },
];

/** 取一個格子的顯示用數值（處理人數、天數的「每店」換算）。回 null 表示空白。 */
export function rowValue(row: PnlRowDef, line: PnlLine, side?: PnlSide): number | null {
  if (row.composite) return null;
  if (!row.key) return null;
  // 營收毛利率：總部欄顯示 JSON 毛利率、督導欄顯示督導毛利額 ÷ 督導營業額（沒有可用毛利率為「—」）
  if (row.id === 'gpMargin' && (side === 'hq' || side === 'sup')) return line.pickMargin;
  const v = line[row.key] as unknown;
  if (typeof v !== 'number') return null;
  if (row.fmt === 'days') return line.storeCount > 0 ? line.days / line.storeCount : null;
  if (row.blankWhenZero && v === 0) return null;
  return v;
}

/** 人數列：藥師／非藥師／行政／工讀（彙總時為各月平均） */
export function headcountParts(line: PnlLine): [number, number, number, number] {
  const m = Math.max(1, line.monthCount);
  return [line.hcPharmacist / m, line.hcStaff / m, line.hcAdmin / m, line.hcParttime / m];
}
