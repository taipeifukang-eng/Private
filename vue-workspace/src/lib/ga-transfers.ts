// Q28 轉移單：狀態與事件文字（頁面與資產詳情共用）。規則本體在 lib/workspace/general-affairs/transfer-rules.ts（前後端同一份）。
export { PLACE_KINDS, PLACE_KIND_LABEL, transferSideLabel, transferStatusLabel, transferPlaceText, type PlaceKind } from "../../../lib/workspace/general-affairs/transfer-rules";
export const TRANSFER_STATUS_LABEL: Record<string, string> = {
  PENDING_HANDOVER: "等轉出門市確認交出",
  PENDING_RECEIVE: "等轉入門市確認收到",
  COMPLETED: "已完成",
  CANCELLED: "已取消",
};
export const TRANSFER_STATUS_SHORT: Record<string, string> = {
  PENDING_HANDOVER: "待交出", PENDING_RECEIVE: "待收到", COMPLETED: "已完成", CANCELLED: "已取消",
};
export const TRANSFER_EVENT_LABEL: Record<string, string> = {
  TRANSFER_REQUESTED: "總務發起轉移", TRANSFER_HANDED_OVER: "轉出門市確認交出", STORE_TRANSFER: "轉入門市確認收到（已換店）", PLACE_TRANSFER: "確認收到（已換地點）", TRANSFER_CANCELLED: "取消轉移",
};
/** 發起後「下一步等誰」：轉出端是門市就等該店店長，否則等總務。 */
export const handoverWaitText = (fromStore: boolean) => (fromStore ? "等轉出門市店長確認交出" : "等總務確認交出");
export const assetNoun = (type: string) => (type === "FACILITY" ? "設施" : "設備");

export type TransferRow = {
  id: string; transfer_no: string; asset_type: "EQUIPMENT" | "FACILITY"; asset_id: string; asset_name: string; asset_code: string | null;
  from_store_id: string | null; to_store_id: string | null; from_store_name: string | null; to_store_name: string | null;
  /** 轉出／轉入端類型：STORE 門市、DEPARTMENT 總部使用單位、WAREHOUSE 倉庫；舊單沒有顯示文字（from_place／to_place）時退回門市名稱 */
  from_kind?: "STORE" | "DEPARTMENT" | "WAREHOUSE"; to_kind?: "STORE" | "DEPARTMENT" | "WAREHOUSE"; from_place?: string | null; to_place?: string | null; status: string; reason: string; note: string | null;
  open_request_count: number; requested_by_name: string | null; requested_at: string; handover_by_name: string | null; handover_at: string | null; handover_note: string | null;
  received_by_name: string | null; received_at: string | null; receive_note: string | null; cancelled_by_name: string | null; cancelled_at: string | null; cancel_reason: string | null;
  canHandover: boolean; canReceive: boolean; canCancel: boolean;
};
/** 一張單的轉出／轉入顯示文字（門市、總部單位、倉庫都適用）。 */
export const transferFromText = (t: Pick<TransferRow, "from_place" | "from_store_name">) => t.from_place || t.from_store_name || "—";
export const transferToText = (t: Pick<TransferRow, "to_place" | "to_store_name">) => t.to_place || t.to_store_name || "—";
import type { MovedRow } from "./ga-asset-move";
export type TransferDetail = TransferRow & {
  /** 第 4 批 G27：確認收到時一起搬走的單（含沒搬、要人工處理的舊式工單）。 */
  moved?: MovedRow[];
  events: { id: string; event_type: string; reason: string | null; note: string | null; open_request_count: number | null; actor_name: string | null; created_at: string; from_place?: string | null; to_place?: string | null }[];
  photos: { id: string; step: "HANDOVER" | "RECEIVE"; file_name: string; content_type: string; url: string | null }[];
};
/** 台北時間的「月/日 時:分」。 */
export const formatDateTime = (v?: string | null) =>
  v ? new Date(v).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
