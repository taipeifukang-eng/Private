/**
 * 藥師服務年限保證金：共用型別（前端、API、Vitest 共用，不可使用 Node 專屬 API）。
 * 資料列型別的欄位名與規格第 3 節資料表一致；月份一律是服務月份 YYYY-MM，日期一律 YYYY-MM-DD。
 */
export type TermYears = 1 | 2;
export type ContractOrigin = 'new' | 'renegotiated' | 'term_change' | 'import';
export type EndType = 'resigned' | 'breach' | 'converted' | 'expired' | 'void';
export type LineStatus = 'pay' | 'paused' | 'makeup_only';
export type AdjustmentKind = 'makeup' | 'clawback' | 'leave_clawback';
export type RefundStatus = 'pending' | 'confirmed' | 'collected' | 'waived';
export type RunSource = 'system' | 'import';

/** 經理同意（破例、改約、逾期通知、免退共用） */
export interface Approval {
  approver: string;
  approved_on: string;
  reason: string;
}

export interface RegionRate {
  key: string;
  name: string;
  counties: string[];
  y1: number;
  y2: number;
}

export interface RateRow {
  id: string;
  effective_from: string;
  renewal_use_new: boolean;
  regions: RegionRate[];
  note?: string | null;
  created_by?: string | null;
  created_at?: string | null;
}

export interface StateRow {
  id: number;
  row_version: number;
  imported_through: string | null;
}

export interface EndInfo {
  notice_date?: string | null;
  approval?: Approval | null;
  reason?: string | null;
  waive?: Approval | null;
  note?: string | null;
  [key: string]: unknown;
}

export interface ContractRow {
  id: string;
  employee_code: string;
  employee_name: string;
  store_id: string | null;
  store_code: string;
  store_name: string;
  region_key: string;
  term_years: TermYears;
  sign_date: string | null;
  start_month: string;
  monthly_amount: number;
  rate_id: string | null;
  origin: ContractOrigin;
  previous_contract_id: string | null;
  exception: Approval | null;
  approval: Approval | null;
  /** 只有匯入能寫，只作用第一期 */
  schedule_override: Record<string, number> | null;
  file_path: string | null;
  note: string | null;
  end_type: EndType | null;
  /** 最後服務月份（含）；作廢可空 */
  last_month: string | null;
  end_date: string | null;
  end_info: EndInfo | null;
  created_by?: string | null;
  created_at?: string | null;
  updated_by?: string | null;
  updated_at?: string | null;
}

export interface RunRow {
  month: string;
  source: RunSource;
  confirmed_by?: string | null;
  confirmed_at?: string | null;
  people: number;
  total: number;
}

export interface LineRow {
  month: string;
  contract_id: string;
  employee_code: string;
  employee_name: string;
  store_id: string | null;
  store_code: string;
  store_name: string;
  base: number;
  adjust: number;
  amount: number;
  status: LineStatus;
  term_no: number;
  auto_renewed: boolean;
  note: string | null;
}

export interface AdjustmentRow {
  id: string;
  contract_id: string;
  employee_code: string;
  pay_month: string;
  target_month: string;
  amount: number;
  kind: AdjustmentKind;
  reason: string;
  applied: boolean;
  created_by?: string | null;
  created_at?: string | null;
}

export interface RefundMonth {
  month: string;
  amount: number;
}

export interface RefundRow {
  id: string;
  contract_id: string;
  term_no: number;
  amount: number;
  detail: RefundMonth[];
  status: RefundStatus;
  confirmed_on: string | null;
  confirmed_by?: string | null;
  collected_on: string | null;
  collected_by?: string | null;
  waiver: Approval | null;
  note: string | null;
}

export interface EventRow {
  id: number;
  at: string;
  actor: string | null;
  action: string;
  contract_id: string | null;
  month: string | null;
  detail: unknown;
}

/** employee_movement_history 用到的欄位。調店：store_id＝新門市，old_value／new_value＝原／新門市「名稱」。 */
export interface MovementRow {
  id?: string;
  employee_code: string;
  movement_type: string;
  movement_date: string;
  store_id: string | null;
  old_value?: string | null;
  new_value?: string | null;
  created_at?: string | null;
}

export interface StoreRow {
  id: string;
  store_code: string;
  store_name: string;
  short_name?: string | null;
  address?: string | null;
}

export interface CalcInput {
  contracts: ContractRow[];
  rates: RateRow[];
  /** 已確認月份的明細 */
  lines: LineRow[];
  adjustments: AdjustmentRow[];
  movements: MovementRow[];
  stores: StoreRow[];
  /** 台灣日期 YYYY-MM-DD */
  today: string;
  runs?: RunRow[];
  refunds?: RefundRow[];
  imported_through?: string | null;
}

export interface Term {
  term_no: number;
  start_month: string;
  end_month: string;
  monthly_amount: number;
  auto_renewed: boolean;
  /** 本期順延（留停）的月份 */
  paused_months: string[];
}

export interface DraftLine extends LineRow {
  term_years: TermYears;
  /** 本期第幾個發放月（留停月不累加） */
  term_month_no: number;
  /** 跨區未處理而暫停 */
  hold: boolean;
}

export type PendingType = 'cross_region' | 'cross_returned' | 'import_cross_region' | 'conflict' | 'resigned' | 'import_resigned' | 'mismatch' | 'clawback_after_end';

export interface PendingItem {
  type: PendingType;
  /** true：該月不可確認 */
  blocking: boolean;
  contract_id: string;
  employee_code: string;
  employee_name: string;
  /** 從哪個月起受影響（提示類為該筆月份） */
  month: string;
  message: string;
  refund_amount?: number;
  /** 跨區但合約已登錄期滿：要先撤銷終止才能改約或違約 */
  needs_reopen?: boolean;
}

export interface MonthDraft {
  month: string;
  state: 'draft' | 'confirmed' | 'future';
  pay_date: string;
  can_confirm: boolean;
  blockers: string[];
  people: number;
  total: number;
  lines: DraftLine[];
  /** 本月自動續約 */
  renewed: DraftLine[];
}

export interface EndPreview {
  term_no: number;
  term_start: string;
  term_end: string;
  /** 本期已做滿（不用退） */
  completed: boolean;
  last_month: string;
  refund_amount: number;
  /** 本期逐月已確認淨額 */
  detail: RefundMonth[];
}

export interface ContractSummary {
  contract_id: string;
  status: 'upcoming' | 'active' | 'paused' | 'stopping' | 'ended';
  term_no: number;
  term_month_no: number;
  term_start: string;
  /** 本期到期月（含順延） */
  due_month: string;
  monthly_amount: number;
  /** 已確認發放累計 */
  paid_total: number;
}

export interface ScheduleMonth {
  month: string;
  term_no: number;
  confirmed: boolean;
  status: LineStatus;
  base: number;
  adjust: number;
  amount: number;
}

export interface Quote {
  ok: boolean;
  errors: string[];
  county: string | null;
  region_key: string | null;
  rate_id: string | null;
  start_month: string | null;
  end_month: string | null;
  monthly_amount: number;
  total: number;
}
