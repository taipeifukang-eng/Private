// 到期提醒看板：前端的型別與 API 包裝。規則（頁籤、狀態文字、年限到期日）與伺服端共用 lib/workspace/general-affairs/due-board-rules.ts。
import { api } from "../api";
import { downloadCsv } from "./ga-inventory-stock";
import type { DueItemRef, DueSource, DueStatus, DueStatusFilter, DueTab, DueTabFilter } from "../../../lib/workspace/general-affairs/due-board-rules";

export * from "../../../lib/workspace/general-affairs/due-board-rules";

export type DueRow = {
  source: DueSource; ref_id: string; due_date: string; days_left: number; tab: DueTab; title: string; sub: string | null;
  store_id: string | null; store_label: string | null; category_label: string | null; handled_status: DueStatus; note_count: number; can_note: boolean;
};
export type DueCounts = { overdue: number; d30: number; d60: number; d90: number; within30: number; all: number };
export type DueBoard = {
  data: DueRow[]; total: number; counts: DueCounts; sources: DueSource[]; canManage: boolean; canExport: boolean; unsetLifeCount: number; unsetWarrantyCount: number; today: string;
};
export type DueQuery = { source: DueSource | ""; tab: DueTabFilter; status: DueStatusFilter; storeId: string; q: string; page: number; pageSize: number };
export type DueUnsetRow = { equipment_id: string; name: string; asset_code: string | null; store_id: string | null; store_label: string | null; category: string | null; purchased_at: string | null; life_years: number | null; reason: "NO_LIFE" | "NO_PURCHASED_AT" | "NO_WARRANTY_END" };
export type DueNotes = {
  title: string; handled_status: DueStatus;
  notes: { id: string; note: string; by: string | null; at: string }[];
  events: { id: string; from_status: DueStatus | null; to_status: DueStatus; reason: string | null; note: string | null; by: string | null; at: string }[];
};
export type DueStatusResult = { total: number; updated: number; unchanged: number; skipped: { source: string | null; ref_id: string | null; due_date: string | null; code: string; reason: string }[] };

export function loadDueBoard(q: DueQuery) {
  const p = new URLSearchParams({ page: String(q.page), pageSize: String(q.pageSize), tab: q.tab, status: q.status });
  if (q.source) p.set("source", q.source);
  if (q.storeId) p.set("storeId", q.storeId);
  if (q.q.trim()) p.set("q", q.q.trim());
  return api<DueBoard>("general-affairs/due-board?" + p);
}
export function loadDueUnset(page: number, pageSize: number, reason: string, storeId: string) {
  const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (reason) p.set("reason", reason);
  if (storeId) p.set("storeId", storeId);
  return api<{ data: DueUnsetRow[]; total: number; counts: { all: number; NO_LIFE: number; NO_PURCHASED_AT: number } }>("general-affairs/due-board/unset?" + p);
}
export function loadDueWarrantyUnset(page: number, pageSize: number, storeId: string) {
  const p = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (storeId) p.set("storeId", storeId);
  return api<{ data: DueUnsetRow[]; total: number }>("general-affairs/due-board/warranty-unset?" + p);
}
/** 批次選取「符合目前篩選的全部」的上限（與伺服端批次標狀態上限相同）。 */
export const DUE_SELECT_ALL_MAX = 200;
/** 取出符合目前篩選的項目（最多 DUE_SELECT_ALL_MAX 筆，每次最多 100 筆分頁抓）；回傳是否被上限截斷。 */
export async function loadDueMatching(q: Omit<DueQuery, "page" | "pageSize">): Promise<{ rows: DueRow[]; total: number; truncated: boolean }> {
  const rows: DueRow[] = [];
  let total = 0;
  for (let page = 1; rows.length < DUE_SELECT_ALL_MAX; page++) {
    const res = await loadDueBoard({ ...q, page, pageSize: 100 });
    total = res.total;
    rows.push(...res.data);
    if (!res.data.length || rows.length >= res.total) break;
  }
  return { rows: rows.slice(0, DUE_SELECT_ALL_MAX), total, truncated: total > DUE_SELECT_ALL_MAX };
}
export function loadDueNotes(ref: DueItemRef) {
  const p = new URLSearchParams({ source: ref.source, ref: ref.ref_id, due: ref.due_date });
  return api<{ data: DueNotes }>("general-affairs/due-board/notes?" + p);
}
export function setDueStatus(items: DueItemRef[], status: DueStatus, reason: string, note: string) {
  return api<{ data: DueStatusResult }>("general-affairs/due-board/status", { method: "POST", body: JSON.stringify({ items, status, reason: reason || null, note: note || null }) });
}
export function addDueNote(ref: DueItemRef, note: string) {
  return api<{ data: { id: string } }>("general-affairs/due-board/note", { method: "POST", body: JSON.stringify({ ...ref, note }) });
}
/** 下載到期清冊（Excel）：失敗回說明文字，成功回空字串。 */
export function downloadDueRoster(opts: { from?: string; to?: string; storeId?: string; status?: "all" | "open" } = {}) {
  const p = new URLSearchParams({ format: "xlsx" });
  if (opts.from) p.set("from", opts.from);
  if (opts.to) p.set("to", opts.to);
  if (opts.storeId) p.set("storeId", opts.storeId);
  if (opts.status) p.set("status", opts.status);
  return downloadCsv("general-affairs/due-board/roster", p);
}
export function saveLifeDefaults(items: { category_id: string; years: number }[], overwrite: boolean) {
  return api<{ data: { updated: number; skipped: { category_id: string | null; code: string; reason: string }[] } }>("general-affairs/due-board/life-defaults", { method: "POST", body: JSON.stringify({ items, overwrite }) });
}
