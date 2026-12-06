// 第三批交接作業：型別與顯示文字（頁面、對話框共用）。規則本體在 lib/workspace/general-affairs/handover-rules.ts（前後端同一份）。
export {
  CHECK_STATUS_LABEL, CUSTODY_EVENT_LABEL, CUSTODY_OUTCOME_LABEL, CUSTODY_REASON_LABEL, CUSTODY_REASONS, CUSTODY_STATUS_LABEL, HANDOVER_EVENT_LABEL,
  HANDOVER_PARTY_LABEL, HANDOVER_STATUS_LABEL, HOLDING_STATUS_LABEL, SIGN_METHOD_LABEL,
} from "../../../lib/workspace/general-affairs/handover-rules";

export type HandoverParty = "OUT" | "IN";
export type HandoverRow = {
  id: string; handover_no: string; store_id: string; store_name: string | null; out_user_id: string; out_name: string; in_user_id: string; in_name: string;
  status: "PENDING_SIGN" | "WAITING_CLOSE" | "CLOSED" | "CANCELED"; status_label: string; note: string | null; out_signed_at: string | null; in_signed_at: string | null;
  closed_by_name: string | null; closed_at: string | null; closed_note: string | null; canceled_by_name: string | null; canceled_at: string | null; canceled_reason: string | null;
  created_by_name: string | null; created_at: string; updated_at: string;
  party: HandoverParty | null; canView: boolean; canCheck: boolean; canSign: boolean; canClose: boolean; canCancel: boolean; signProblem: string | null;
};
export type HandoverItem = {
  id: string; equipment_id: string; asset_code: string | null; property_no: string | null; name: string; brand: string | null; model: string | null; serial_number: string | null;
  equipment_status: string | null; sort_order: number;
  out_status: "PENDING" | "OK" | "DIFF"; out_note: string | null; out_checked_at: string | null; in_status: "PENDING" | "OK" | "DIFF"; in_note: string | null; in_checked_at: string | null;
};
export type HandoverEvent = { id: string; event_type: string; actor_name: string | null; note: string | null; metadata: Record<string, any>; created_at: string };
export type HandoverDetail = HandoverRow & {
  out_signature?: string | null; in_signature?: string | null; out_signed: boolean; in_signed: boolean; items: HandoverItem[]; events: HandoverEvent[]; sign_url: string | null; sign_url_error: string | null; pending: number;
};

export type CustodyRow = {
  id: string; handover_no: string; employee_id: string; employee_code: string | null; employee_name: string; department_name: string | null; position: string | null;
  reason_kind: string; reason_label: string; receiver_employee_id: string | null; receiver_name: string | null; status: "OPEN" | "CLOSED" | "CANCELED"; status_label: string;
  sign_method: string | null; signed_at: string | null; signed_by_name: string | null; outcome: string | null; outcome_label: string | null; moved_count: number | null; skipped_count: number | null;
  note: string | null; closed_by_name: string | null; closed_at: string | null; canceled_by_name: string | null; canceled_at: string | null; canceled_reason: string | null;
  created_by_name: string | null; created_at: string; updated_at: string; item_count?: number;
  canEdit: boolean; canSign: boolean; canClose: boolean; canCancel: boolean; closeOutcome: "TRANSFER" | "HOLDING"; closeProblem: string | null;
};
export type CustodyItem = {
  id: string; equipment_id: string; asset_code: string | null; property_no: string | null; name: string; brand: string | null; model: string | null; serial_number: string | null;
  use_department_name: string | null; location_name: string | null; sort_order: number; note: string | null;
};
export type CustodyDetail = CustodyRow & { signature: string | null; items: CustodyItem[]; events: HandoverEvent[]; holding: { id: string; holding_no: string; status: string } | null };
export type EmployeeOption = { id: string; employee_code: string | null; employee_name: string; position: string | null; is_active?: boolean; held_count?: number; has_open_handover?: boolean };

export type HoldingRow = {
  id: string; holding_no: string; source_handover_id: string; origin_employee_id: string; origin_employee_code: string | null; origin_employee_name: string; origin_department_name: string | null;
  origin_position: string | null; status: "HOLDING" | "TRANSFERRED"; status_label: string; transferred_to_name: string | null; transferred_at: string | null; transferred_by_name: string | null;
  transfer_note: string | null; created_by_name: string | null; created_at: string; item_count?: number; canTransfer: boolean;
};
export type HoldingItem = CustodyItem & { result: "TRANSFERRED" | "SKIPPED" | null; result_note: string | null; released_at: string | null };
export type HoldingDetail = HoldingRow & { items: HoldingItem[]; events: HandoverEvent[] };

export const handoverStateClass = (s: string) => `h-${s}`;
export const itemSpec = (i: { brand?: string | null; model?: string | null; serial_number?: string | null }) => [i.brand, i.model, i.serial_number ? `序號 ${i.serial_number}` : null].filter(Boolean).join(" ／ ");
