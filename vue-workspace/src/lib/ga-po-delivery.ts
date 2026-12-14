// 採購直送門市／部門確認收貨（第二批 G）：頁面共用的型別、文字與 API 呼叫。規則在 lib/workspace/general-affairs/po-delivery-rules.ts（伺服端與頁面共用）。
import { api } from "../api";
import { remainingText, type DeliveryRow } from "../../../lib/workspace/general-affairs/po-delivery-rules";

export { remainingText, type DeliveryRow };
export type DeliveryList = {
  rows: DeliveryRow[];
  summary: { open: number; proxy_due: number; reported: number };
  is_ga: boolean;
  can_manage: boolean;
  today: string;
  /** 今年與明年還沒匯入並發布假日年曆的年度。 */
  calendar_years_missing: number[];
};
export type ConfirmResult = { confirmed: number; failed: number; results: Array<{ id: string; ok: boolean; error?: string; code?: string; cards?: number }> };
export type HomeReceive = {
  store_receive?: { count: number; top: Array<{ id: string; po_no: string; dest_label: string; arrived_on: string; remaining_days: number }> };
  receive_proxy_due?: { count: number; top: any[] } | null;
  receive_reported?: { count: number; top: any[] } | null;
};
export type Confirmers = { managers: Array<{ user_id: string; name: string }>; receivers: Array<{ user_id: string; name: string }> };
export type UnitOption = { id: string; name: string; type: string };
export type ReceivePreview = {
  groups: Array<{ dest_type: string; dest_label: string; card_count: number; due_on: string }>;
  due_on: string; received_date: string; calendar_missing: boolean;
};

const BASE = "general-affairs/po-delivery";
const post = <T>(path: string, body: unknown) => api<T>(`${BASE}/${path}`, { method: "POST", body: JSON.stringify(body) });

export const loadDeliveryList = (status: "OPEN" | "DONE" | "ALL", q = "") =>
  api<{ data: DeliveryList }>(`${BASE}?status=${status}${q ? `&q=${encodeURIComponent(q)}` : ""}`).then((r) => r.data);
export const loadHomeReceive = () => api<{ data: HomeReceive }>(`${BASE}/home`).then((r) => r.data);
export const confirmDeliveries = (ids: string[], note: string) => post<{ data: ConfirmResult }>("confirm", { ids, note: note.trim() || undefined }).then((r) => r.data);
export const reportDelivery = (id: string, text: string) => post<{ data: DeliveryRow }>(`${id}/report`, { text }).then((r) => r.data);
export const proxyDeliveries = (ids: string[], reason: string) => post<{ data: ConfirmResult }>("proxy", { ids, reason }).then((r) => r.data);
export const releaseDelivery = (id: string, action: "RELEASE" | "RETURN", note: string) => post<{ data: DeliveryRow }>(`${id}/release`, { action, note: note.trim() || undefined }).then((r) => r.data);
export const previewReceive = (poId: string, receivedDate: string, lines: Array<{ po_item_id: string; delivered_qty: string; accepted_qty?: string | null }>) =>
  post<{ data: ReceivePreview }>("receive-preview", { po_id: poId, received_date: receivedDate || undefined, lines }).then((r) => r.data);
export const loadUnits = () => api<{ data: UnitOption[] }>(`${BASE}/units`).then((r) => r.data);
export const loadConfirmers = (unitId: string) => api<{ data: Confirmers }>(`${BASE}/units/${unitId}/confirmers`).then((r) => r.data);
export const saveReceivers = (unitId: string, userIds: string[]) => api<{ data: Confirmers }>(`${BASE}/units/${unitId}/receivers`, { method: "PUT", body: JSON.stringify({ user_ids: userIds }) }).then((r) => r.data);
export const searchUsers = (q: string) => api<{ data: Array<{ user_id: string; name: string; employee_code: string | null; job_title: string | null }> }>(`${BASE}/user-options?q=${encodeURIComponent(q)}`).then((r) => r.data);
export const loadPayUnconfirmed = (requestId: string) => api<{ data: { count: number; items: Array<{ po_id: string; po_no: string; pending: number; reported: number }> } }>(`${BASE}/pay-unconfirmed?requestId=${requestId}`).then((r) => r.data);

/** 確認人說明：有收貨人先顯示收貨人，其次主管；都沒有就會走總務代確認。 */
export function confirmersText(c: Confirmers | null): string {
  if (!c) return "";
  const names = (rows: Array<{ name: string }>) => rows.map((r) => r.name).join("、");
  if (!c.managers.length && !c.receivers.length) return "這個部門還沒有主管或收貨人，到貨後只能由總務在 5 個工作天後代確認。";
  const parts: string[] = [];
  if (c.managers.length) parts.push(`主管：${names(c.managers)}`);
  if (c.receivers.length) parts.push(`收貨人：${names(c.receivers)}`);
  else parts.push("尚未指定收貨人（由主管確認）");
  return parts.join("；");
}
