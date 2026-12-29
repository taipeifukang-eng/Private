/**
 * 藥師服務年限保證金 API 的請求與回傳型別（畫面與伺服器共用，只有型別）。
 * 基底路徑 /api/workspace/pharmacist-guarantee；前端用 api<型別>("pharmacist-guarantee/...")。
 *
 * - 所有寫入的 body 都要帶 version（取最近一次 GET 或寫入回傳的值）；成功回 { success: true, version, ... }。
 * - 錯誤回 { error: 中文訊息 }：400 內容不對、403 沒權限或來源不對、404、409 版本衝突或已鎖定（請重新整理）。
 * - 金額一律由伺服器重算；前端送的 expected* 只用來比對，不一致回 409。
 * - session：capabilities.pharmacists＝看得到「藥師管理」頁；capabilities.pharmacistGuarantee＝有「服務保證金」分頁；
 *   capabilities.pharmacistManagement＝有原藥師權限（false 時不可呼叫 pharmacists/* API，只顯示保證金分頁）。
 */
import type {
  AdjustmentKind, AdjustmentRow, Approval, ContractRow, ContractSummary, EndPreview, EndType, EventRow, MonthDraft,
  PendingItem, PendingType, Quote, RateRow, RefundRow, RefundStatus, RegionRate, RunSource, ScheduleMonth, Term, TermYears,
} from './types';
import type { ExportRow } from './calc';
import type { ImportDecision, ImportResult } from './import-parse';

export type {
  AdjustmentKind, Approval, ContractRow, EndPreview, EndType, ExportRow, ImportDecision, ImportResult, Quote, RateRow,
  RefundStatus, RegionRate, ScheduleMonth, Term, TermYears,
};

export interface PgCaps {
  view: boolean;
  edit: boolean;
  confirm: boolean;
  admin: boolean;
}

export interface PgRun {
  month: string;
  source: RunSource;
  people: number;
  total: number;
  confirmed_at: string | null;
  confirmed_by_name: string | null;
}

export interface PgMonth {
  month: string;
  state: MonthDraft['state'];
  payDate: string;
  canConfirm: boolean;
  /** 不能確認的原因（已確認月份只有一句「已經確認」） */
  blockers: string[];
  people: number;
  total: number;
  lines: MonthDraft['lines'];
  /** 本月自動續約 */
  renewed: MonthDraft['lines'];
  /** 已確認月份才有 */
  run: PgRun | null;
  /** 是最後一個系統確認月份（解除鎖定按鈕仍要另看 caps.admin；可能因退款或留停扣回被擋） */
  canUnlock: boolean;
}

/** 合約列表用：合約欄位＋目前期別摘要。 */
export interface PgContractItem extends ContractRow, Omit<ContractSummary, 'contract_id' | 'monthly_amount'> {
  /** 合約上的月額（簽約時）；目前這一期的月額見 current_amount */
  monthly_amount: number;
  current_amount: number;
  region_name: string;
  /** 目前所屬門市（依調店異動推） */
  current_store_code: string;
  current_store_name: string;
  /** 離職／違約結案但離職日還沒填（匯入資料），可用 PATCH 補填 end_date */
  needs_end_date: boolean;
}

export type PgPending = Omit<PendingItem, 'type'> & { type: PendingType | 'missing_end_date' };

export interface PgRefund extends RefundRow {
  employee_code: string;
  employee_name: string;
  store_code: string;
  store_name: string;
  end_type: EndType | null;
  end_date: string | null;
  confirmed_by_name: string | null;
  collected_by_name: string | null;
}

export interface PgAdjustment extends AdjustmentRow {
  employee_name: string;
  created_by_name: string | null;
  /** 併入月份已確認，不可改刪 */
  locked: boolean;
}

export interface PgRate extends RateRow {
  /** 已用於確認月份或已被合約使用：不可改、不可刪 */
  locked: boolean;
  in_use: boolean;
}

/** GET /?month=YYYY-MM（view） */
export interface PgOverview {
  version: number;
  caps: PgCaps;
  today: string;
  importedThrough: string | null;
  lastConfirmed: string | null;
  nextMonth: string;
  /** 沒有任何合約與確認月份（可匯入舊資料） */
  isEmpty: boolean;
  month: PgMonth;
  /** 已確認月份，舊到新 */
  runs: PgRun[];
  contracts: PgContractItem[];
  pending: PgPending[];
  refunds: PgRefund[];
  adjustments: PgAdjustment[];
  rates: PgRate[];
}

export interface PgEvent extends EventRow {
  actor_name: string | null;
}

/** GET /contracts/:id（view） */
export interface PgContractDetail {
  version: number;
  contract: PgContractItem;
  terms: Term[];
  schedule: ScheduleMonth[];
  adjustments: PgAdjustment[];
  refund: PgRefund | null;
  events: PgEvent[];
  /** 同一員編的其他合約（含作廢） */
  others: Pick<ContractRow, 'id' | 'start_month' | 'last_month' | 'term_years' | 'end_type' | 'origin' | 'previous_contract_id'>[];
}

/** GET /employees?q=（edit）：在職藥師；同一人掛兩家門市會有兩列。 */
export interface PgEmployee {
  employee_code: string;
  employee_name: string;
  store_id: string;
  store_code: string;
  store_name: string;
  county: string | null;
  region_key: string | null;
  region_name: string | null;
  eligible: boolean;
  reason: string | null;
}
export interface PgEmployees {
  employees: PgEmployee[];
}

/** 新簽的輸入。store_id 不給時取該員目前門市；簽約日之後有調店的，伺服器改用簽約當時的門市。 */
export interface PgContractInput {
  employee_code: string;
  store_id?: string | null;
  term_years: TermYears;
  sign_date: string;
  /** 破例從簽約當月起算 */
  exception?: Approval | null;
  file_path?: string | null;
  note?: string | null;
}

/** POST /quote（edit）：body＝PgContractInput */
export interface PgQuote extends Quote {
  region_name: string | null;
  store_id: string | null;
  store_code: string | null;
  store_name: string | null;
  /** 不擋存檔的提醒 */
  warnings: string[];
}

/** POST /contracts（edit）：body＝PgContractInput & { version } */
export interface PgWriteResult {
  success: true;
  version: number;
  id?: string;
}

/** PATCH /contracts/:id（edit）。end_date 只能用在離職／違約結案且離職日空白的合約（補填）。 */
export interface PgContractPatch {
  version: number;
  file_path?: string | null;
  note?: string | null;
  end_date?: string;
}

/**
 * POST /contracts/:id/end-preview 與 /contracts/:id/end（edit）。
 * resigned：endDate 必須等於人員異動的離職日。breach：違約日。
 * converted（公司改約）：newContract 與 approval 必填；新約起算月依簽約日。
 * expired（期滿不續約／改年限）：noticeDate 必填，逾期要 approval；endDate 給該期任一天（通常是到期月月底）；
 * 要改年限就給 newContract（起算月固定是期滿次月，sign_date 不給時用通知日）。
 */
export interface PgEndRequest {
  type: Exclude<EndType, 'void'>;
  endDate: string;
  noticeDate?: string | null;
  approval?: Approval | null;
  /** 免退（只限離職／違約） */
  waive?: Approval | null;
  newContract?: (Omit<PgContractInput, 'employee_code' | 'sign_date'> & { sign_date?: string }) | null;
  note?: string | null;
}
export interface PgEndCommit extends PgEndRequest {
  version: number;
  /** 預覽看到的退款金額；與伺服器重算不同回 409 */
  expectedRefund?: number;
}
export interface PgEndPreview {
  version: number;
  preview: EndPreview;
  /** 會產生退款紀錄（本期沒做滿且金額大於 0） */
  refund_required: boolean;
  /** 寫入時的終止日（expired 固定為期滿日） */
  end_date: string;
  notice: { deadline: string; late: boolean } | null;
  newContract: PgQuote | null;
  /** 有任何一項就不能送出 */
  errors: string[];
}
export interface PgEndResult extends PgWriteResult {
  new_contract_id: string | null;
  refund_id: string | null;
}

/** POST /contracts/:id/reopen、/contracts/:id/void、/months/:m/unlock */
export interface PgReasonBody {
  version: number;
  reason: string;
}

/** POST /adjustments（edit；帶 id＝修改）。makeup 為正數，clawback／leave_clawback 為負數。 */
export interface PgAdjustmentBody {
  version: number;
  id?: string;
  contract_id: string;
  pay_month: string;
  target_month: string;
  amount: number;
  kind: AdjustmentKind;
  reason: string;
}
/** DELETE /adjustments/:id、DELETE /rates/:id */
export interface PgVersionBody {
  version: number;
}

/** POST /months/:m/confirm（confirm） */
export interface PgConfirmBody {
  version: number;
  expectedTotal: number;
  expectedPeople: number;
}

/** GET /months/:m/export（view；只限已確認月份）。欄序：門市代號、月份、員編、姓名、藥師服務年限保證金、備註。 */
export interface PgExport {
  month: string;
  rows: ExportRow[];
}

/** POST /refunds/:id/step（edit） */
export interface PgRefundStepBody {
  version: number;
  to: RefundStatus;
  date?: string;
  reason?: string;
  /** to='waived' 必填 */
  waiver?: Approval | null;
}

/** POST /rates（admin；帶 id＝修改） */
export interface PgRateBody {
  version: number;
  id?: string;
  effective_from: string;
  renewal_use_new: boolean;
  regions: RegionRate[];
  note?: string | null;
}

/**
 * POST /files（edit；body { type, size }）回簽名上傳網址，前端用 PUT 直接傳到儲存桶，path 放進 file_path。
 * 掛到合約時伺服器才驗檔頭。GET /files?path= 回 { url }。
 */
export interface PgUpload {
  path: string;
}
export interface PgUploadTicket extends PgUpload {
  url: string;
}
export interface PgFileUrl {
  url: string;
}

/**
 * POST /import/preview、/import/commit（admin；multipart）。
 * 欄位：file（xlsx）、options（JSON 字串，PgImportOptions）；commit 另帶 version（文字）。
 */
export interface PgImportOptions {
  through?: string;
  /** 鍵＝員編 */
  decisions?: Record<string, ImportDecision>;
}
export interface PgImportPreview {
  version: number;
  fileName: string;
  through: string;
  counts: { contracts: number; runs: number; lines: number; adjustments: number; refunds: number };
  months: ImportResult['months'];
  differences: ImportResult['differences'];
  /** end_date 空字串＝離職日還沒填（可以先匯入，之後補填） */
  decisions: ImportResult['decisions'];
  warnings: ImportResult['warnings'];
  unknown_employees: ImportResult['unknown_employees'];
  /** 合約門市改用系統目前門市（與 Excel 部門不同）的人 */
  store_changes: ImportResult['store_changes'];
  /** 匯入界線以前就調到合約區以外、仍照發的人（請使用者確認） */
  cross_region: { employee_code: string; employee_name: string; message: string }[];
  /** 匯入後下一個月的草稿（含人員異動） */
  draft: { month: string; people: number; total: number };
  canCommit: boolean;
  blockReason: string | null;
}
export interface PgImportResult {
  success: true;
  version: number;
  contracts: number;
  runs: number;
  lines: number;
  adjustments: number;
  refunds: number;
  through: string;
}
