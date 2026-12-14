// G14 至 G17 需求單與料件處理單：頁面用的型別與小工具（規則在 lib/workspace/general-affairs/request-rules.ts，伺服端與頁面共用）。
import { ApiError } from "../api";
import { isBackfilled } from "../../../lib/workspace/general-affairs/backdate-rules";
import { ONBOARDING_LABEL } from "../../../lib/workspace/general-affairs/asset-fields";

export type RequestAbilities = {
  accept: boolean; reject: boolean; requestSupplement: boolean; updateProgress: boolean; requestStoreConfirmation: boolean; assign: boolean; cancel: boolean; reopen: boolean;
  withdraw: boolean; submitSupplement: boolean; confirmComplete: boolean; reportProblem: boolean; confirmIsProxy: boolean; stockIssue: boolean; purchaseReview: boolean;
  comment: boolean; internalComment: boolean;
};
export type RequestRow = {
  id: string; request_no: string; store_id: string; request_type: string; title: string; description: string; resource_type: string | null;
  desired_quantity: number | null; desired_unit: string | null; desired_spec: string | null; impact_description: string | null; temporary_workaround: string | null;
  contact_name: string | null; contact_phone: string | null; main_status: string; intake_route: string | null; assignee_role: string | null; assignee_name: string | null;
  maintenance_request_id: string | null; public_progress: string | null; rejection_reason: string | null; rejection_note: string | null; supplement_type: string | null; supplement_note: string | null;
  /** F1 實際提出日（YYYY-MM-DD；沒補登＝建單當天）；與 created_at 的台北日期不同就是「補登」 */
  reported_on: string;
  created_at: string; updated_at: string; created_by_name?: string | null;
  // 第二批 F 組：急迫程度（門市一般／緊急，總務四級）與緊急原因
  priority?: "low" | "normal" | "high" | "urgent"; urgent_reason?: string | null;
  internal_note?: string | null; cancel_reason?: string | null; reopened_count?: number; waiting_confirm_since?: string | null;
  store?: { id: string; store_code: string; store_name: string; short_name: string | null } | null;
  equipment?: { id: string; name: string; asset_code: string | null } | null;
  part?: { id: string; name: string; part_code: string | null; base_unit?: string | null } | null;
  is_overdue_confirm?: boolean; unread_store_comment_count?: number; store_reply_pending?: boolean;
};
export type RequestStats = Record<string, number>;
export type RequestPerms = { manage: boolean; create: boolean; purchaseManage: boolean; purchaseView: boolean; stockIssue: boolean; commentOwn: boolean; confirmOwn: boolean; stores: string[] };
export type CommentView = {
  id: string; visibility: string; body: string; original_body?: string | null; created_by_name: string | null; created_at: string; edited_at: string | null;
  is_edited: boolean; is_deleted: boolean; mine: boolean; can_edit: boolean; can_delete: boolean; source_context: string; read_by_name: string | null; read_at: string | null;
};
export type EventView = { id: string; event_type: string; title: string; description: string | null; created_by_name: string | null; created_at: string; visibility?: string; proxy_for_store?: boolean };
export type LinkedOrder = { id: string; po_no: string; status: string; expected_delivery_date: string | null; ordered_qty: number; received_qty: number; total_amount?: number; vendor_name?: string | null };

export const PO_STATUS_LABEL: Record<string, string> = {
  DRAFT: "草稿", PENDING_APPROVAL: "待核准", APPROVED: "已核准待下訂", ORDERED: "已下訂", PARTIALLY_RECEIVED: "部分到貨", RECEIVED: "全部到貨", CLOSED: "已結案", CANCELED: "已取消",
};
export const storeText = (s?: { store_name: string; short_name: string | null } | null) => (s ? s.short_name || s.store_name : "（門市資料不可見）");
export const targetText = (r: RequestRow) => r.equipment?.name || (r.part ? `${r.part.name}${r.part.part_code ? "（" + r.part.part_code + "）" : ""}` : "");
/** F1：實際提出日與建單日（台北）不同＝補登。 */
export const reportedBackfilled = (r: { reported_on?: string | null; created_at?: string | null }): boolean => isBackfilled(r.reported_on, r.created_at);
export const reportedDay = (r: { reported_on?: string | null; created_at?: string | null }): string => (r.reported_on ? String(r.reported_on).slice(0, 10) : String(r.created_at || "").slice(0, 10));
export const num = (n: number | null | undefined) => (n === null || n === undefined ? "" : Number(n).toLocaleString("zh-TW", { maximumFractionDigits: 4 }));
export const money = (n: number | null | undefined) => (n === null || n === undefined ? "" : "$" + Number(n).toLocaleString("zh-TW", { maximumFractionDigits: 0 }));
/** 每次開表單產生一個固定識別（防連點與重送重複建立）。 */
export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
export const isStale = (e: unknown) => e instanceof ApiError && (e.data?.code === "STALE" || e.status === 409);

// ---- 第二批：需求單選卡出庫（ga_ws_req_card_issue 等）
export type IssueCard = {
  id: string; asset_code: string | null; property_no: string | null; serial_number: string | null; in_date: string | null; /** 沒有金額權限時沒有這個鍵 */ price_gross?: number | null;
  location_id: string; location_name: string | null; label_status: string | null; can_issue: boolean; blocked_reason: string | null;
};
export type IssuePools = {
  part: { id: string; name: string; part_code: string | null; base_unit: string | null; is_substitute: boolean };
  card_only: boolean; requested_quantity: number | null; requested_unit: string | null; remaining: number | null;
  card_pools: Array<{ location_id: string; location_name: string; available: number; blocked: number }>;
  qty_pools: Array<{ location_id: string; location_name: string; quantity_base: number }>;
};
export type CardIssueItem = { id: string; equipment_id: string; asset_code: string | null; property_no: string | null; serial_number: string | null; part_name: string | null; from_place: string | null };
export type CardIssue = { id: string; issue_no: string; issued_count: number; substitute_reason: string | null; notes: string | null; created_by_name: string | null; created_at: string; items: CardIssueItem[] };
export type CardIssueRequestInfo = {
  id: string; request_no: string; title: string; desired_quantity: number | null; desired_unit: string | null;
  part: { id: string; name: string; part_code: string | null } | null; store: { id: string; store_code: string; store_name: string; short_name: string | null } | null;
};
/** 卡標籤（貼標）進度的白話：卡剛入庫時多半還沒貼標。 */
export const labelStatusText = (s: string | null | undefined) => (s ? (ONBOARDING_LABEL as Record<string, { equipment: string }>)[s]?.equipment || s : "—");
/** 「自動選最舊 N 張」：從已排序（最舊在前）的可出卡取前 N 張的 id。N 不合法或超過可出張數時以可出張數為上限。 */
export function pickOldestCards(cards: Array<Pick<IssueCard, "id" | "can_issue">>, n: number): string[] {
  const count = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  return cards.filter((c) => c.can_issue).slice(0, count).map((c) => c.id);
}
/** 出庫量不足時的提示：可出 M 張、需求 R，R 大於 M 時說明其餘要走採購單。 */
export function shortageHint(available: number, remaining: number | null): string {
  if (remaining === null || !(remaining > 0)) return "";
  if (available >= remaining) return "";
  return `倉庫目前只能先出 ${available} 張，其餘 ${Math.max(0, remaining - available)} 請走採購單。`;
}
