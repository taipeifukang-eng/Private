/**
 * 各督導損益表：共用型別（前端、API、Vitest 共用，不可使用 Node 專屬 API）。
 * 欄位名稱照規格第 3 節 jsonb 鍵。
 */

/** 督導資料來源標記 */
export type RevenueSource = 'file' | 'derived' | 'estimated';
export type RentSource = 'file' | 'carried' | 'missing';
export type PickSide = 'hq' | 'sup';
export type PnlSide = 'hq' | 'sup' | 'final';

/** 總部目標（supervisor_pnl_store_months.hq） */
export interface HqMonth {
  /** 日均毛利（JSON monthTargets） */
  daily_gp: number;
  /** 月營業額目標（JSON monthRevenueTargets / adjustedMonthRevenueTargets，已含活動） */
  revenue_json: number;
  /** 營業天數（JSON adjustedMonthDays，缺則 monthDays） */
  days: number;
  /** 營收毛利率，百分比（33.7 = 33.7%） */
  gross_margin_pct: number;
  /** 活動日營業額目標（nextEventRevenueTarget），非活動月為 0 */
  event_revenue: number;
  /** 台灣日期 YYYY-MM-DD，沒有則 null */
  opening_date: string | null;
  is_new: boolean;
}

/** 督導預算（supervisor_pnl_store_months.sup；manual 為同名鍵的 Partial 覆蓋） */
export interface SupMonth {
  supervisor_label: string | null;
  daily_gp: number | null;
  gp_file: number | null;
  file_days: number | null;
  one_off: number;
  revenue_file: number | null;
  revenue_source: RevenueSource;
  /** 隱含毛利率（小數，0.3378 = 33.78%） */
  implied_margin: number | null;
  rx_general: number | null;
  rx_chronic: number | null;
  hc_pharmacist: number;
  hc_staff: number;
  hc_admin: number;
  hc_parttime: number;
  overtime: number;
  bonus: number;
  rent_house: number | null;
  rent_other: number | null;
  rent_source: RentSource;
  repair: number | null;
  marketing: number | null;
  entertainment: number | null;
  stationery: number | null;
  /** 此店此月的問題代碼 */
  issues: string[];
}

/** 統一費用範本（supervisor_pnl_template.values） */
export interface TemplateValues {
  amortization: number | null;
  utilities: number | null;
  telecom: number | null;
  misc: number | null;
  /** 稅率，百分比（5 = 5%） */
  tax_rate: number;
  unit_pharmacist: number;
  unit_staff: number;
  unit_admin: number;
  unit_parttime: number;
  repair: number | null;
  marketing: number | null;
  entertainment: number | null;
  stationery: number | null;
}

/** 範本科目的門市例外（fixed_override） */
export type FixedOverride = Partial<
  Pick<
    TemplateValues,
    'amortization' | 'utilities' | 'telecom' | 'misc' | 'repair' | 'marketing' | 'entertainment' | 'stationery'
  >
>;

/** supervisor_pnl_store_months 一列 */
export interface StoreMonthRow {
  year?: number;
  store_id: string;
  month: number;
  hq: HqMonth | null;
  sup: SupMonth | null;
  manual: Partial<SupMonth> | null;
  fixed_override: FixedOverride | null;
  pick_revenue: PickSide | null;
  pick_gp: PickSide | null;
  pick_rx?: PickSide | null;
  sup_changed_after_pick?: boolean;
}

/** 問題清單 */
export type IssueLevel = 'block' | 'warn' | 'info';
export interface Issue {
  code: string;
  level: IssueLevel;
  sheet: string | null;
  cell: string | null;
  store: string | null;
  month: number | null;
  message: string;
}

/** 督導 Excel 解析結果 */
export interface ParsedSupStore {
  rawName: string;
  matchedStoreId: string | null;
  months: Record<number, SupMonth>;
}
export interface ParsedSupFile {
  supervisorLabel: string | null;
  year: number;
  stores: ParsedSupStore[];
  issues: Issue[];
}

/** 年度目標 JSON 解析後的單店資料 */
export interface HqJsonStore {
  name: string;
  /** 督導區（已去掉尾端「督導區」），僅供參考 */
  supervisor: string | null;
  daily: number[];
  revenue: number[];
  days: number[];
  /** 營收毛利率，百分比 */
  gm: number;
  event: number[];
  openingDateTW: string | null;
}
export interface ParsedHqJson {
  exportDate: string | null;
  year: number | null;
  stores: HqJsonStore[];
  issues: Issue[];
}

/** 可被比對的門市（來自 stores 表） */
export interface StoreRef {
  id: string;
  shortName: string;
  storeName?: string | null;
  storeCode?: string | null;
}
