// 採購直送門市／部門確認收貨（第二批 G 組）：純函式規則。資料庫函式 ga_ws_po_confirm*／ga_po_can_confirm 是真正的把關；這裡是 API 邊界驗證、畫面用的標籤與狀態機，單元測試與資料庫行為逐項對照。
import { CONFIRM_WORKDAYS, proxyDue } from "./workdays-rules";

export const DELIVERY_STATUSES = ["PENDING", "CONFIRMED", "REPORTED", "PROXY_CONFIRMED"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];
export const DEST_TYPES = ["WAREHOUSE", "DEPARTMENT", "STORE"] as const;
export type DestType = (typeof DEST_TYPES)[number];
export const DEST_LABEL: Record<DestType, string> = { WAREHOUSE: "總部倉庫", DEPARTMENT: "總部部門", STORE: "指定門市" };
export const DELIVERY_ACTIONS = ["confirm", "report", "proxy", "release", "return"] as const;
export type DeliveryAction = (typeof DELIVERY_ACTIONS)[number];

export const DELIVERY_NOTE_MAX = 200;
export const DELIVERY_REPORT_MAX = 500;
export const DELIVERY_BATCH_MAX = 100;
export const CARD_PENDING_MESSAGE = "這批設備還在等門市確認收貨，確認後才能使用";
/** 標籤頁在待確認卡上顯示的標示。 */
export const CARD_PENDING_LABEL = "待門市確認";
/** 設備卡是否還在等門市確認：確認單是待確認或異常保留；退貨處理（release_action=RETURN）後卡可轉回倉庫或報廢，不再算待確認。與資料庫 ga_card_pending_confirm 同規則。 */
export function isCardPendingConfirm(c: { status?: string | null; release_action?: string | null } | null | undefined): boolean {
  if (!c) return false;
  return (c.status === "PENDING" || c.status === "REPORTED") && c.release_action !== "RETURN";
}

export function deliveryStatusLabel(status: string, releaseAction?: string | null): string {
  if (status === "PENDING") return "待門市確認";
  if (status === "CONFIRMED") return "已確認收貨";
  if (status === "PROXY_CONFIRMED") return "總務代確認";
  if (status === "REPORTED") return releaseAction === "RETURN" ? "異常（退貨處理）" : "異常保留";
  return status;
}

/** 待確認期間（含異常保留）設備卡被擋的動作。資料庫用資料表觸發器守衛，每一張表對應一個動作；只有列印貼標籤放行。 */
export const PENDING_CARD_GUARDS = [
  { action: "transfer", label: "轉移", table: "ga_asset_transfers" },
  { action: "scrap", label: "報廢", table: "ga_equipment_scrap_orders" },
  { action: "stocktake", label: "盤點納入與核准", table: "ga_stocktake_items" },
  { action: "card_issue", label: "需求單選卡出庫", table: "ga_card_issue_items" },
  { action: "handover", label: "店長交接", table: "ga_handover_items" },
  { action: "custody_handover", label: "人員設備交接", table: "ga_custody_handover_items" },
  { action: "custody_holding", label: "總務暫管", table: "ga_custody_holding_items" },
] as const;
export const PENDING_CARD_ALLOWED = ["print_label"] as const;

/** 待確認或異常保留中的卡只能列印貼標籤。 */
export function pendingCardAllows(action: string): boolean {
  return (PENDING_CARD_ALLOWED as readonly string[]).includes(action);
}

/** 確認人身分：門市＝名單內的店長（含代理店長，同為 store_manager）；督導（supervisor）、區經理（area_manager）不行；部門＝組織主管（主管、副主管、代理主管）或總務指定的收貨人。 */
export type ConfirmerFacts = {
  destType: "STORE" | "DEPARTMENT";
  /** 登入者在該門市名單上的身分（store_managers.role_type）。 */
  storeRoleTypes?: readonly string[];
  /** 登入者是該部門目前有效的主管、副主管或代理主管。 */
  isUnitManager?: boolean;
  /** 登入者是該部門的收貨人。 */
  isUnitReceiver?: boolean;
};
export function canConfirmDelivery(f: ConfirmerFacts): boolean {
  if (f.destType === "STORE") return (f.storeRoleTypes || []).includes("store_manager");
  return !!f.isUnitManager || !!f.isUnitReceiver;
}

export type DeliveryFacts = { status: DeliveryStatus; releaseAction?: string | null; today: string; dueOn: string; storeClosed?: boolean };

/** 狀態機：回傳該動作之後的狀態；不合法回 null（理由見 deliveryBlockReason）。 */
export function nextDeliveryStatus(f: DeliveryFacts, action: DeliveryAction): DeliveryStatus | null {
  if (action === "confirm") return f.status === "PENDING" && !f.storeClosed ? "CONFIRMED" : null;
  if (action === "report") return f.status === "PENDING" && !f.storeClosed ? "REPORTED" : null;
  if (action === "proxy") return f.status === "PENDING" && proxyDue(f.today, f.dueOn) ? "PROXY_CONFIRMED" : null;
  if (action === "release") return f.status === "REPORTED" && !f.releaseAction ? "PENDING" : null;
  if (action === "return") return f.status === "REPORTED" && !f.releaseAction ? "REPORTED" : null;
  return null;
}

export function deliveryBlockReason(f: DeliveryFacts, action: DeliveryAction): string | null {
  if (nextDeliveryStatus(f, action)) return null;
  if (action === "proxy" && f.status === "PENDING") return `還沒超過 ${CONFIRM_WORKDAYS} 個工作天（到期日 ${f.dueOn}，當天結束後才可代確認）`;
  if (action === "proxy" && f.status === "REPORTED") return "這筆是異常保留，請先處理異常（放行或退貨）";
  if ((action === "confirm" || action === "report") && f.storeClosed) return "這間門市已閉店，只能由總務代確認";
  if ((action === "confirm") && f.status === "REPORTED") return "這筆已回報異常，請等總務處理後再確認";
  if ((action === "release" || action === "return") && !(f.status === "REPORTED" && !f.releaseAction)) return "這筆不是等待處理的異常";
  return "這筆已經處理過了，請重新整理畫面";
}

// ---------------------------------------------------------------- API 邊界驗證
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text = (v: unknown) => String(v ?? "").trim();
function obj(input: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("送出的內容格式錯誤");
  const raw = input as Record<string, unknown>;
  for (const k of Object.keys(raw)) if (!allowed.includes(k)) throw new Error(`不支援的欄位：${k}`);
  return raw;
}
function ids(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0) throw new Error("請至少勾選一筆");
  if (v.length > DELIVERY_BATCH_MAX) throw new Error(`一次最多處理 ${DELIVERY_BATCH_MAX} 筆`);
  const out = v.map((x) => text(x));
  if (out.some((x) => !UUID.test(x))) throw new Error("勾選的資料格式錯誤，請重新整理畫面");
  return Array.from(new Set(out));
}

export function validateConfirmPayload(input: unknown): { ids: string[]; note: string | null } {
  const r = obj(input, ["ids", "note"]);
  const note = text(r.note) || null;
  if (note && note.length > DELIVERY_NOTE_MAX) throw new Error(`備註不可超過 ${DELIVERY_NOTE_MAX} 字`);
  return { ids: ids(r.ids), note };
}
export function validateReportPayload(input: unknown): { text: string } {
  const r = obj(input, ["text"]);
  const t = text(r.text);
  if (!t) throw new Error("回報異常必須填寫說明（短少、破損或其他狀況）");
  if (t.length > DELIVERY_REPORT_MAX) throw new Error(`說明不可超過 ${DELIVERY_REPORT_MAX} 字`);
  return { text: t };
}
export function validateProxyPayload(input: unknown): { ids: string[]; reason: string } {
  const r = obj(input, ["ids", "reason"]);
  const reason = text(r.reason);
  if (!reason) throw new Error("代確認必須填寫原因");
  if (reason.length > DELIVERY_NOTE_MAX) throw new Error(`原因不可超過 ${DELIVERY_NOTE_MAX} 字`);
  return { ids: ids(r.ids), reason };
}
export function validateReleasePayload(input: unknown): { action: "RELEASE" | "RETURN"; note: string | null } {
  const r = obj(input, ["action", "note"]);
  const a = text(r.action).toUpperCase();
  if (a !== "RELEASE" && a !== "RETURN") throw new Error("處理方式只能是放行或退貨");
  const note = text(r.note) || null;
  if (note && note.length > DELIVERY_NOTE_MAX) throw new Error(`備註不可超過 ${DELIVERY_NOTE_MAX} 字`);
  if (a === "RETURN" && !note) throw new Error("退貨必須填寫處理說明");
  return { action: a, note };
}
export function validateReceivePreviewPayload(input: unknown): { po_id: string; received_date: string | null; lines: Array<{ po_item_id: string; delivered_qty: string; accepted_qty: string | null }> } {
  const r = obj(input, ["po_id", "received_date", "lines"]);
  const poId = text(r.po_id);
  if (!UUID.test(poId)) throw new Error("採購單格式錯誤");
  const date = text(r.received_date) || null;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("到貨日期格式錯誤（YYYY-MM-DD）");
  if (!Array.isArray(r.lines)) throw new Error("到貨品項格式錯誤");
  if (r.lines.length > 50) throw new Error("一次最多 50 個品項");
  const lines = r.lines.map((l) => {
    const x = obj(l, ["po_item_id", "delivered_qty", "accepted_qty", "reason", "location_id", "received_part_id", "change_reason", "serials"]);
    const id = text(x.po_item_id);
    if (!UUID.test(id)) throw new Error("到貨品項格式錯誤");
    const dq = text(x.delivered_qty);
    if (!/^\d+(\.\d{1,4})?$/.test(dq)) throw new Error("到貨量必須是數字");
    const aq = text(x.accepted_qty) || null;
    if (aq && !/^\d+(\.\d{1,4})?$/.test(aq)) throw new Error("驗入量必須是數字");
    return { po_item_id: id, delivered_qty: dq, accepted_qty: aq };
  });
  return { po_id: poId, received_date: date, lines };
}
export function validateReceiversPayload(input: unknown): { user_ids: string[] } {
  const r = obj(input, ["user_ids"]);
  if (!Array.isArray(r.user_ids)) throw new Error("收貨人格式錯誤");
  if (r.user_ids.length > 10) throw new Error("一個部門最多指定 10 位收貨人");
  const out = r.user_ids.map((x) => text(x));
  if (out.some((x) => !UUID.test(x))) throw new Error("收貨人格式錯誤");
  return { user_ids: Array.from(new Set(out)) };
}

/** 清單篩選：狀態只收 OPEN（待處理）、DONE（已完成）、ALL。 */
export function validateListFilters(params: URLSearchParams): { status: "OPEN" | "DONE" | "ALL"; q: string | null; store_id: string | null } {
  const status = (text(params.get("status")) || "OPEN").toUpperCase();
  if (status !== "OPEN" && status !== "DONE" && status !== "ALL") throw new Error("狀態篩選只能是待處理、已完成或全部");
  const q = text(params.get("q")).slice(0, 60) || null;
  const store = text(params.get("storeId")) || null;
  if (store && !UUID.test(store)) throw new Error("門市格式錯誤");
  return { status, q, store_id: store };
}

// ---------------------------------------------------------------- 顯示用
export type DeliveryRow = {
  id: string; po_no: string; dest_label: string; dest_type: string; status: DeliveryStatus; status_label: string; arrived_on: string; due_on: string;
  remaining_days: number | null; proxy_due: boolean; calendar_missing: boolean; store_closed: boolean; card_count: number;
  items: Array<{ item_name: string; qty: number; unit: string; asset_codes: string[] }>;
  can_confirm?: boolean; can_report?: boolean; can_proxy?: boolean; can_release?: boolean;
  report_text?: string | null; proxy_reason?: string | null; proxy_by_name?: string | null; confirmed_by_name?: string | null; release_action?: string | null;
};

/** 店長手機清單上的「剩餘工作天」文字。 */
export function remainingText(row: Pick<DeliveryRow, "status" | "remaining_days" | "proxy_due" | "release_action">): string {
  if (row.status === "REPORTED") return row.release_action === "RETURN" ? "退貨處理中" : "異常保留中（倒數暫停）";
  if (row.status !== "PENDING") return "";
  if (row.proxy_due) return "已超過 5 個工作天（總務可代確認）";
  if (row.remaining_days === 0 || row.remaining_days === null) return "今天是最後一天";
  return `剩 ${row.remaining_days} 個工作天`;
}

/** 店長端清單不可出現的欄位（金額、廠商）。 */
export const STORE_SIDE_FORBIDDEN_KEYS = ["unit_price", "unit_price_gross", "line_amount", "line_gross", "vendor_id", "vendor_name", "vendor_name_snapshot", "total_amount", "subtotal", "tax_amount", "purchase_amount", "acquisition_amount_net", "acquisition_amount_gross"] as const;
