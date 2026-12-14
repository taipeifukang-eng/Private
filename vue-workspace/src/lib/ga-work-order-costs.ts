// 第二批 F 組：工單維修金額與轉請款頁面用的型別與小工具（規則在 lib/workspace/general-affairs/work-order-cost-rules.ts，伺服端與頁面共用同一份）。
import {
  ALL_PRIORITIES, COST_STATE_LABELS, FEE_KIND_LABELS, PAY_LIGHT_LABELS, PAY_LIGHT_TONES, TAX_MODE_LABELS, TAX_MODES, WARRANTY_LABELS, WORK_ORDER_DEFAULT_CATEGORY, WORK_ORDER_SOURCE_LABEL,
  costStateLabel, groupClaimRows, isOverQuote, isOverdue, isPinned, money, payLightLabel, priorityLabel, splitFeeAmount, warrantyLabel, workOrderCostErrorMessage,
  type CostState, type FeeKind, type PayLight, type TaxMode, type WarrantyState,
} from "../../../lib/workspace/general-affairs/work-order-cost-rules";

export {
  ALL_PRIORITIES, COST_STATE_LABELS, FEE_KIND_LABELS, PAY_LIGHT_LABELS, PAY_LIGHT_TONES, TAX_MODE_LABELS, TAX_MODES, WARRANTY_LABELS, WORK_ORDER_DEFAULT_CATEGORY, WORK_ORDER_SOURCE_LABEL,
  costStateLabel, groupClaimRows, isOverQuote, isOverdue, isPinned, money, payLightLabel, priorityLabel, splitFeeAmount, warrantyLabel, workOrderCostErrorMessage,
};
export type { CostState, FeeKind, PayLight, TaxMode, WarrantyState };

/** 工單費用明細（只有金額權限者的詳情才有）。 */
export type WoFee = {
  id: string; kind: FeeKind; line_no: number; vendor_id: string; vendor_name: string | null; item_name: string;
  amount_untaxed: number; tax_amount: number; amount_total: number; note: string | null; updated_at: string;
  pr_id: string | null; pr_no: string | null; pr_status: string | null;
};
export type WoCostEvent = { id: string; event_type: string; at: string; actor_name: string | null; metadata: Record<string, any> };
export type WoCost = {
  warranty_state: WarrantyState; warranty_label: string; warranty_end_date: string | null;
  actual_status: "UNFILLED" | "FILLED" | "NO_COST"; cost_state: CostState;
  over_quote_reason: string | null; warranty_charge: boolean; warranty_charge_reason: string | null;
  quote_total: number; actual_total: number; over_quote: boolean; cost_claim_locked: boolean; claim_block_reason: string | null; pay_light: PayLight;
  fees: WoFee[]; events: WoCostEvent[];
};
export type WoScheduleEvent = { id: string; event_type: "priority_change" | "expected_date"; at: string; actor_name: string | null; metadata: Record<string, any> };
export type WoCostAbilities = { canView: boolean; canManage: boolean; canClaim: boolean; claimMissing: string[] };

/** 可轉請款的費用列（claimable）與預覽分組（payment-preview）。 */
export type ClaimableFee = {
  fee_id: string; wo_id: string; wo_no: string; title: string; store_id: string; store_label: string; store_closed: boolean;
  vendor_id: string; vendor_name: string | null; item_name: string; amount_untaxed: number; tax_amount: number; amount_total: number;
  completed_at: string | null; completion_method: string | null;
};
export type PreviewLine = ClaimableFee & { default_unit_type: "STORE"; default_unit_id: string; default_unit_label: string | null; default_category_id: string | null; default_category_name: string | null };
export type PreviewGroup = {
  vendor_id: string; vendor_name: string | null; buyer_company_id: string | null; buyer_name: string | null; buyer_tax_id: string | null; buyer_from_store: boolean;
  fee_count: number; amount_total: number; lines: PreviewLine[];
};
/** 工單請款單明細（請款單詳情的 wo_lines）。 */
export type WoPayLine = {
  id: string; line_no: number; fee_id: string; wo_id: string; wo_no: string; wo_title: string | null; store_id: string | null; store_label: string | null; vendor_id: string; item_name: string;
  claim_untaxed: number; claim_tax: number; claim_total: number; active: boolean; fee_total: number | null; fee_changed: boolean;
  usage_unit_type: "STORE" | "DEPARTMENT" | "DORM" | null; usage_unit_id: string | null; usage_unit_label: string | null; usage_note: string | null;
  expense_category_id: string | null; expense_category_name: string | null;
};

export const COST_EVENT_LABELS: Record<string, string> = {
  fee_add: "新增費用", fee_update: "修改費用", fee_delete: "刪除費用", no_cost: "標示無對外費用", over_quote_reason: "寫下超報價原因", warranty_charge: "保固內仍收費",
  priority_change: "調整急迫程度", expected_date: "調整預計完工日", pay_link: "轉入請款單", pay_release: "請款單作廢，釋放費用", legacy_backfill: "補填舊工單金額",
};
export const LIGHT_CLASS: Record<PayLight, string> = { NA: "none", NONE: "idle", IN_REQUEST: "info", PARTIAL: "warn", PAID: "ok" };
