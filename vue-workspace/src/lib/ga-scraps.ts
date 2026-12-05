// ga-s2 F4 設備報廢單：型別與顯示文字（頁面、對話框、設備詳情、店長待辦卡共用）。規則本體在 lib/workspace/general-affairs/scrap-rules.ts（前後端同一份）。
export {
  DISPOSAL_METHODS, DISPOSAL_METHOD_LABEL, SCRAP_EVENT_LABEL, SCRAP_MESSAGES, SCRAP_PHOTO_MAX, SCRAP_STATUS_LABEL, SCRAP_STATUSES,
} from "../../../lib/workspace/general-affairs/scrap-rules";

export type ScrapRow = {
  id: string; scrap_no: string; equipment_id: string; equipment_name: string; equipment_code: string | null; store_id: string | null; store_name: string | null;
  /** 建單當時設備放置處文字；總部與倉庫設備 store_id 為空，store_name 會退回這段文字 */
  place_label?: string | null; source_type?: string | null; source_id?: string | null;
  status: "DRAFT" | "PENDING_APPROVAL" | "WAITING_DISPOSAL" | "CLOSED" | "CANCELED";
  reason: string; disposal_method: string; disposal_method_label: string; replacement_equipment_id: string | null; request_id: string | null;
  created_by: string | null; created_by_name: string | null; submitted_at: string | null; approved_by_name: string | null; approved_at: string | null; approved_note: string | null;
  last_reject_by_name: string | null; last_reject_at: string | null; last_reject_reason: string | null;
  disposed_by_name: string | null; disposed_at: string | null; disposed_note: string | null; disposed_by_proxy: boolean; closed_at: string | null;
  canceled_by_name: string | null; canceled_at: string | null; canceled_reason: string | null; created_at: string; updated_at: string;
  canEdit: boolean; canSubmit: boolean; canCancel: boolean; canApprove: boolean; canReject: boolean; canDispose: boolean; problem: string | null;
};

export type ScrapDetail = ScrapRow & {
  equipment: { id: string; name: string; asset_code: string | null; status: string; qr_token_revoked_at: string | null } | null;
  replacement: { id: string; name: string; asset_code: string | null } | null;
  request: { id: string; title: string } | null;
  /** 來源是盤點（盤虧自動建立的草稿）時有值 */
  source?: { type: "STOCKTAKE"; plan_id: string; plan_no: string; plan_name: string; can_open: boolean } | null;
  store_has_managers: boolean;
  events: { id: string; event_type: string; from_status: string | null; to_status: string | null; actor_name: string | null; note: string | null; metadata: Record<string, any>; created_at: string }[];
  photos: { id: string; step: "PROPOSE" | "DISPOSAL"; file_name: string; content_type: string; url: string | null }[];
};

export type ScrapCandidate = {
  id: string; asset_code: string | null; name: string; store_id: string | null; store_code: string | null; store_name: string | null;
  /** 放置處文字（門市、總部單位與保管人、倉庫）與類型 */
  place?: string; holder_kind?: "STORE" | "DEPARTMENT" | "WAREHOUSE"; brand: string | null; model: string | null;
};

export const scrapStatusClass = (s: string) => `s-${s}`;
