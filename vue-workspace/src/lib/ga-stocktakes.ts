// 設備盤點：型別與顯示用小工具（頁面、對話框共用）。規則本體在 lib/workspace/general-affairs/stocktake-rules.ts（前後端同一份）。
export * from "../../../lib/workspace/general-affairs/stocktake-rules";
import type { DiffTag, StocktakeCondition, StocktakeDisposition, StocktakeItemKind, StocktakeStatus, StocktakeType, StocktakeUnitKind } from "../../../lib/workspace/general-affairs/stocktake-rules";

export type Progress = { total: number; counted: number; surplus: number };

export type PlanRow = {
  id: string; plan_no: string; name: string; base_date: string; stocktake_type: StocktakeType; sample_percent: number | null; status: StocktakeStatus; note: string | null;
  snapshot_equipment_count: number; snapshot_quantity_count: number; created_by_name: string | null; created_at: string; updated_at: string;
  recount_started_at: string | null; submitted_by_name: string | null; submitted_at: string | null; approved_by_name: string | null; approved_at: string | null; approved_note: string | null;
  last_reject_by_name: string | null; last_reject_at: string | null; last_reject_reason: string | null; closed_at: string | null;
  canceled_by_name: string | null; canceled_at: string | null; canceled_reason: string | null;
  progress: Progress;
  can_start_recount: boolean; can_reopen: boolean; can_submit: boolean; can_approve: boolean; can_reject: boolean; can_cancel: boolean; can_review: boolean; can_count: boolean;
};

export type UnitRow = {
  id: string; plan_id: string; unit_kind: StocktakeUnitKind; store_id: string | null; department_id: string | null; location_id: string | null; label: string;
  count_done_at: string | null; count_done_by_name: string | null; progress: Progress; can_count: boolean;
};

export type Summary = { total: number; counted: number; uncounted: number; ok: number; withDiff: number; byTag: Record<DiffTag, number> };

/** 盤點後續：盤盈（清冊外）項目的補建卡待辦 */
export type CardTodoStatus = "OPEN" | "DONE" | "CANCELLED";
export const CARD_TODO_STATUS_LABEL: Record<CardTodoStatus, string> = { OPEN: "待處理", DONE: "已完成", CANCELLED: "已取消" };
export type CardTodo = {
  id: string; plan_id: string; plan_no?: string | null; plan_name?: string | null; item_id: string | null; item_name: string; place_text: string | null;
  scan_info: { brand_model?: string; serial_number?: string; note?: string; review_note?: string; counted_by_name?: string; counted_at?: string } | null;
  status: CardTodoStatus; equipment_id: string | null; done_at: string | null; done_by_name: string | null; canceled_at: string | null; canceled_by_name: string | null; canceled_reason: string | null; created_at: string;
};
export type CardTodoAbilities = { build: boolean; cancel: boolean };
/** 盤虧核准後自動建立的報廢單草稿 */
export type PlanScrapOrder = { id: string; scrap_no: string; equipment_id: string; equipment_name: string; equipment_code: string | null; status: string; created_at: string };

export type PlanDetail = PlanRow & {
  scrap_orders?: PlanScrapOrder[];
  units: UnitRow[]; summary: Summary | null;
  events: { id: string; event_type: string; from_status: string | null; to_status: string | null; actor_name: string | null; note: string | null; payload: Record<string, any>; created_at: string }[];
  permissions: { manage: boolean; approve: boolean; view: boolean };
};

export type StocktakeItem = {
  id: string; plan_id: string; unit_id: string; item_kind: StocktakeItemKind; equipment_id: string | null; item_name: string; asset_code: string | null; property_no: string | null;
  brand_model: string | null; serial_number: string | null; snap_status: string | null; snap_location: string | null; snap_custodian: string | null;
  part_code: string | null; base_unit: string | null; system_qty: number | null;
  count_result: "PRESENT" | "ABSENT" | null; counted_qty: number | null; condition: StocktakeCondition;
  custodian_mismatch: boolean; location_mismatch: boolean; label_missing: boolean; actual_location_text: string | null; actual_custodian_text: string | null;
  count_note: string | null; counted_at: string | null; counted_by_name: string | null;
  recount_result: "PRESENT" | "ABSENT" | null; recount_qty: number | null; recount_note: string | null; recounted_at: string | null; recounted_by_name: string | null;
  disposition: StocktakeDisposition | null; review_note: string | null; applied_at: string | null; apply_result: Record<string, any> | null;
  tags: DiffTag[]; effective_disposition: StocktakeDisposition; unit_label?: string | null;
};

export const EVENT_LABEL: Record<string, string> = {
  CREATED: "建立盤點並產生清冊", UNIT_DONE: "單位回報初盤完成", UNIT_REOPENED: "重新開放初盤", RECOUNT_STARTED: "結束初盤、進入複盤", REOPENED: "退回初盤",
  SUBMITTED: "送審", APPROVED: "核准並套用結果", REJECTED: "駁回", CANCELED: "取消盤點", ITEM_APPLIED: "套用處理結果", SURPLUS_ADDED: "記錄盤盈", CARD_TODO_DONE: "補建卡完成", CARD_TODO_CANCELED: "取消補建卡待辦",
};

export const statusClass = (s: string) => `st-${s}`;

/** 項目的盤點結果文字（初盤／複盤）。 */
export function resultText(i: StocktakeItem): string {
  if (i.item_kind === "QUANTITY") {
    const q = i.recount_qty ?? i.counted_qty;
    return q === null ? "未盤" : `${q}${i.base_unit ? " " + i.base_unit : ""}`;
  }
  const r = i.recount_result ?? i.count_result;
  if (i.item_kind === "SURPLUS") return "在（清冊外）";
  return r === "PRESENT" ? "在" : r === "ABSENT" ? "不在" : "未盤";
}

export function flagsText(i: StocktakeItem): string {
  const out: string[] = [];
  if (i.condition === "DAMAGED") out.push("毀損");
  if (i.condition === "IDLE") out.push("閒置");
  if (i.custodian_mismatch) out.push(`保管人不符${i.actual_custodian_text ? "（實際：" + i.actual_custodian_text + "）" : ""}`);
  if (i.location_mismatch) out.push(`地點不符${i.actual_location_text ? "（實際：" + i.actual_location_text + "）" : ""}`);
  if (i.label_missing) out.push("標籤脫落");
  return out.join("、");
}
