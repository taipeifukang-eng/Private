// 第 4.5 批 請款單：頁面用的型別與小工具（規則在 lib/workspace/general-affairs/payment-request-rules.ts，伺服端與頁面共用）。
import {
  PAY_METHODS, PAY_METHOD_LABELS, PR_ACTION_LABELS, PR_STATUS_LABELS, availableActions, checkClaimLimit, holdsQuota, isEditable, lineDiffReasonRequired, paidDateProblem, paidDateRange, payErrorMessage, voidReasonRequired, PAID_BACKDATE_DAYS,
  PAYEE_PAY_METHODS, PAYEE_TYPE_LABELS, PR_KIND_LABELS,
  PR_STATUSES, PR_EVENT_LABELS, PR_UNPAID_STATUSES, PR_UNPAID_FILTER, PR_STATUS_TONES, PR_SUBMITTED_STATUSES, FLOW_ACTIONS, isLocked, isUnpaid, missingDimensionLines, missingDimensionsMessage,
  USAGE_UNIT_TYPE_LABELS, USAGE_UNIT_SELECTABLE, USAGE_NOTE_MAX, defaultExpenseCategoryCode,
  type PrAction, type PrStatus, type UsageUnitType,
} from "../../../lib/workspace/general-affairs/payment-request-rules";

export {
  PR_STATUSES, PR_EVENT_LABELS, PR_UNPAID_STATUSES, PR_UNPAID_FILTER, PR_STATUS_TONES, PR_SUBMITTED_STATUSES, FLOW_ACTIONS, isLocked, isUnpaid, missingDimensionLines, missingDimensionsMessage,
  USAGE_UNIT_TYPE_LABELS, USAGE_UNIT_SELECTABLE, USAGE_NOTE_MAX, defaultExpenseCategoryCode,
};
export type { UsageUnitType };
export { PAY_METHODS, PAY_METHOD_LABELS, PR_ACTION_LABELS, PR_STATUS_LABELS, availableActions, checkClaimLimit, holdsQuota, isEditable, lineDiffReasonRequired, paidDateProblem, paidDateRange, payErrorMessage, voidReasonRequired, PAID_BACKDATE_DAYS, PAYEE_PAY_METHODS, PAYEE_TYPE_LABELS, PR_KIND_LABELS };
import { errorCodeOf as _code, errorText as _text } from "./ga-invoices";
/** 請款單頁的錯誤文字：沿用伺服端白話訊息，再補上新規則的下一步提示。 */
export const payErrorText = (e: unknown, fallback?: string) => payErrorMessage(_code(e), _text(e, fallback));
export type { PrAction, PrStatus };
// 付款日到期自動標記已付款與取消（規則在 lib/workspace/general-affairs/auto-pay-rules.ts，伺服端與頁面共用）。
export {
  AUTO_PAY_REASON, CANCEL_AUTO_PAY_LABEL, CANCEL_AUTO_PAY_NOTE, autoPayHint, autoPaidLabel, canCancelAutoPay, isAutoPaid, resolveAutoPayDate,
} from "../../../lib/workspace/general-affairs/auto-pay-rules";
export { downloadCsv } from "./ga-inventory-stock";
export { dateText, errorCodeOf, errorText, money, newKey, timeText } from "./ga-invoices";
export type { PayAbilities } from "./ga-invoices";
// G46 水電話費請款：來源、帳單能不能請款、缺附件、鎖定、自動標記規則（規則在 lib/workspace/general-affairs/utility-payment-rules.ts，伺服端與頁面共用）。
export {
  EXCLUDED_LABELS, UTILITY_PRINT_HEADERS, billLabel, identifierHeader, isUtilityRequest, missingAttachmentBills, missingAttachmentMessage, noPayeeNotice, sourceName, sourceOf, utilityErrorMessage, utilityPrintRow, voidPaidWarning,
  PR_SOURCE_NAMES, PR_SOURCE_VALUES,
} from "../../../lib/workspace/general-affairs/utility-payment-rules";
export type { PrSourceValue } from "../../../lib/workspace/general-affairs/utility-payment-rules";

export type PrLine = {
  id: string; line_no: number; po_id: string; po_no: string; tax_rate: number; receipt_id: string; receipt_no: string; received_date: string; delivery_note_no: string | null;
  receipt_voided: boolean; receipt_untaxed: number; receipt_total: number; invoice_id: string | null; invoice_no: string | null; invoice_type: string | null; invoice_status: string | null;
  invoice_total: number | null; invoice_missing_image: boolean; claim_untaxed: number; claim_tax: number; claim_total: number; diff_reason: string | null;
  // 第一期 C 組：使用單位（門市／總部部門，送簽時快照名稱）與費用類別；舊單是 null，可編輯狀態直接補選，鎖定的舊單用「補填」。
  usage_unit_type?: UsageUnitType | null; usage_unit_id?: string | null; usage_unit_label?: string | null; usage_note?: string | null; expense_category_id?: string | null; expense_category_name?: string | null;
  items?: Array<{ item_name: string; unit: string | null; ordered_qty: number; unit_price: number; accepted_qty: number; rejected_qty: number; amount_untaxed: number }> | null;
};
export type PrEvent = { id: string; event_type: string; from_status: string | null; to_status: string | null; actor_name: string | null; reason: string | null; amount_total: number | null; payload: Record<string, any>; created_at: string };
export type UtilityBillLine = {
  id: string; line_no: number; bill_id: string; store_id: string | null; location_name: string; expense_type: string; billing_month: string; identifier: string | null; service_label: string | null;
  due_date: string | null; service_period_start?: string | null; service_period_end?: string | null; period_days?: number | null; claim_total: number; active: boolean; bill_amount: number; bill_paid_at: string | null; bill_deleted: boolean; bill_paid_by_this: boolean; attachment_count: number;
  auto_paid_date: string | null; auto_reverted_at: string | null; auto_revert_reason: "RETURN" | "VOID" | null;
  usage_unit_type?: UsageUnitType | null; usage_unit_id?: string | null; usage_unit_label?: string | null; usage_note?: string | null; expense_category_id?: string | null; expense_category_name?: string | null;
};
/** 使用單位選項（ga_ws_pay_usage_units）：門市含已閉店者（標 closed）、總部部門；宿舍預留不出現。 */
export type UsageUnitOptions = { stores: Array<{ id: string; code: string; label: string; closed: boolean }>; departments: Array<{ id: string; code: string; label: string }> };
export type ExpenseCategory = { id: string; code: string; name: string; sort_order: number; is_active: boolean; is_system: boolean; in_use: number; updated_at: string };
export type UtilityPayeeRow = { vendor_id: string; vendor_name: string; vendor_status: string; bill_count: number; eligible_count: number; eligible_amount: number };
export type UtilityCandidateBill = {
  id: string; store_id: string | null; location_name: string; expense_type: string; billing_month: string; identifier: string | null; service_label: string | null; amount: number; due_date: string | null; service_period_start?: string | null; service_period_end?: string | null; period_days?: number | null;
  paid_at: string | null; attachment_count: number; eligible: boolean; code: string | null; reason: string | null; pr_no: string | null;
  // 拆單：有效買受人（帳單沒指定時是公司預設）
  buyer_company_id?: string | null; buyer_name?: string | null; buyer_tax_id?: string | null;
};
/** 可請款帳單依買受人的分組（伺服端順序：預設公司、排序、建立時間；沒有買受人的最後）。 */
export type UtilityBuyerGroup = { buyer_company_id: string | null; buyer_name: string | null; buyer_tax_id: string | null; is_default: boolean; bill_count: number; amount: number };
export type UtilitySplitSibling = { id: string; pr_no: string; status: PrStatus; amount_total: number; buyer_name: string | null };
/** 一次建立多張後的結果每一組。 */
export type UtilityBatchGroup = { pr_id: string; pr_no: string; buyer_company_id: string | null; buyer_name: string | null; buyer_tax_id: string | null; bill_count: number; amount: number };
export type UtilityCandidates = {
  month: string; no_payee_count: number; bills_masked: boolean; payees?: UtilityPayeeRow[]; vendor?: { id: string; name: string; status: string };
  bill_count?: number; eligible_count?: number; eligible_amount?: number; bills?: UtilityCandidateBill[]; groups?: UtilityBuyerGroup[];
};
// 第二批 F 組：工單維修費請款（第三種來源）的權限旗標與明細（沒有金額權限者沒有 wo_lines，改回 wo_lines_masked）
export type { WoPayLine } from "./ga-work-order-costs";
export type UtilityAbilities = {
  wo?: { canView: boolean; canManage: boolean; canClaim: boolean; claimMissing: string[] };
  canView: boolean; canManage: boolean; vendorVisible: boolean; canPickReceipts: boolean; billsVisible: boolean; billManage: boolean; canCreateUtility: boolean; missingForCreate: string[];
};
export type PaymentRequest = {
  id: string; pr_no: string; status: PrStatus; vendor_id: string; vendor_name_snapshot: string | null; vendor_tax_id_snapshot: string | null; vendor_masked: boolean;
  bank_snapshot: { bank_name?: string | null; bank_branch?: string | null; bank_account?: string | null; bank_account_name?: string | null };
  amount_untaxed: number; tax_amount: number; amount_total: number; expected_pay_date: string | null; notes: string | null; line_count: number; po_nos: string[];
  pay_method: string | null; paid_date: string | null; paid_ref: string | null; last_return_reason: string | null; void_reason: string | null;
  created_by_name: string | null; submitted_by_name: string | null; paid_by_name: string | null; voided_by_name: string | null;
  created_at: string; updated_at: string; submitted_at: string | null; paid_at: string | null; voided_at: string | null;
  // 六狀態（第一期 C 組）：待送簽、送財會、退回補件的時間與人；usage_unit_labels／expense_category_names 是清單用的彙總。
  pending_sign_at?: string | null; sent_finance_at?: string | null; sent_finance_by?: string | null; sent_finance_by_name?: string | null; returned_at?: string | null; return_reason?: string | null;
  usage_unit_labels?: string[]; expense_category_names?: string[];
  lines?: PrLine[]; events?: PrEvent[];
  // G46 水電話費請款（採購單沒有這些欄位或是預設值）
  source?: "PURCHASE" | "UTILITY" | "WORK_ORDER"; bill_month?: string | null; auto_mark_paid?: boolean; bill_count?: number; bills_masked?: boolean; bill_lines?: UtilityBillLine[];
  auto_marked_count?: number; auto_reverted_count?: number;
  wo_nos?: string[]; wo_count?: number; wo_lines?: import("./ga-work-order-costs").WoPayLine[]; wo_lines_masked?: boolean;
  // 拆單：同一批一次建立的其他請款單
  split_batch_key?: string | null; split_siblings?: UtilitySplitSibling[];
  // ga-improve-b1：預付款（G1）、付款方式（G4）、同仁代墊（G4）、買受人抬頭（G11）；舊資料都是預設值（一般請款、廠商、沒有抬頭）。
  pay_kind?: "NORMAL" | "PREPAY"; prepay_po_id?: string | null; prepay_po_no?: string | null; prepay_balance?: number; prepay_overdue?: boolean; prepay_overdue_days?: number | null; prepay_unsettled?: boolean;
  prepay_offset_total?: number; prepay_refund_total?: number; prepay_ledger?: PrepayLedgerRow[];
  card_last4?: string | null; pay_card_last4?: string | null; pay_platform?: string | null; platform?: string | null;
  payee_type?: "VENDOR" | "EMPLOYEE"; payee_profile_id?: string | null; payee_name?: string | null; payee_name_snapshot?: string | null;
  payee_account_snapshot?: PayeeAccount | Record<string, never>; payee_account_masked?: boolean; payee_account_last4?: string | null;
  buyer_company_id?: string | null; buyer_title_snapshot?: string | null; buyer_tax_id_snapshot?: string | null;
  // 紙本列印欄位（空白＝列印時用系統預設）
  applicant_name?: string | null; applicant_dept?: string | null; attach_docs?: string | null; reason_override?: string | null;
  print_units?: Record<string, string> | null;
  // 付款日到期自動付款：paid_auto＝這張已付款是系統自動標記的（沒有付款人）；auto_pay_off＝已取消自動付款，系統不會再自動標記。
  paid_auto?: boolean; auto_pay_off?: boolean;
};
export type PayeeAccount = { bank_name?: string | null; bank_branch?: string | null; bank_account?: string | null; bank_account_name?: string | null };
export type PrepayLedgerRow = { id: string; kind: "OFFSET" | "REFUND"; amount: number; receipt_no: string | null; reason: string | null; created_at: string; reversed_at: string | null; reversed_reason: string | null };
export type Candidate = {
  receipt_id: string; receipt_no: string; received_date: string; delivery_note_no: string | null; voucher_status: string; po_id: string; po_no: string; vendor_id: string; vendor_name: string;
  tax_rate: number; receipt_untaxed: number; receipt_tax: number; receipt_total: number; receipt_claimed: number; po_received_total: number; po_claimed_total: number; po_remaining: number;
  po_remaining_max: number; tolerance: number; receipt_prepay_offset?: number; prepay_covered?: boolean;
  invoices: Array<{ id: string; invoice_no: string | null; invoice_type: string; amount_total: number; allocated_total: number; missing_image: boolean }>;
};
export const PR_STATUS_CLASS: Record<string, string> = { DRAFT: "draft", PENDING_SIGN: "pending", SENT_TO_FINANCE: "sent", RETURNED: "returned", PAID: "paid", VOID: "void" };
/** 時間軸事件標籤：以規則檔的 PR_EVENT_LABELS 為準（六狀態用語：送簽、送財會、退回補件、補完送回待送簽、標記已付款、作廢、補填分類）。 */
export const EVENT_LABELS: Record<string, string> = { ...PR_EVENT_LABELS, create: "建立草稿", update: "修改明細或內容" };
export const payeeBankText = (b: PayeeAccount | Record<string, never> | undefined | null) => bankText(b as PaymentRequest["bank_snapshot"]);
/** 付款對象名稱：同仁代墊顯示同仁姓名（含員編快照），其餘顯示廠商名稱。 */
export const payeeName = (r: Pick<PaymentRequest, "payee_type" | "payee_name" | "payee_name_snapshot" | "vendor_name_snapshot">) => (r.payee_type === "EMPLOYEE" ? r.payee_name_snapshot || r.payee_name || "（同仁）" : r.vendor_name_snapshot || "（廠商）");
export const bankText = (b: PaymentRequest["bank_snapshot"] | undefined) =>
  [b?.bank_name, b?.bank_branch, b?.bank_account, b?.bank_account_name].filter(Boolean).join(" / ");
