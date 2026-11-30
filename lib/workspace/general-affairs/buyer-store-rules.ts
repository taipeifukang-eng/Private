// 買受人公司「適用門市」（門市預設買受人）規則（純函式；API、Vue 頁面與單元測試共用）。
// 一間門市最多對應一家買受人公司；設定是「整份取代」：這家公司的適用門市＝送來的 store_ids。與資料庫 ga_ws_buyer_store_set／ga_ws_buyer_store_reapply 對齊。
import { isUuid } from "./rules";

export const MAX_STORES_PER_SAVE = 500;
export const UNMAPPED_FRANCHISE_TEXT = (n: number) => (n > 0 ? `加盟店 ${n} 間尚未設定買受人（登錄帳單時會使用公司預設）` : "");

export type StoreMapRow = {
  store_id: string; store_code: string; store_name?: string | null; short_name?: string | null; is_active: boolean; is_franchise: boolean;
  buyer_company_id: string | null; buyer_company_name?: string | null;
};
export const storeMapLabel = (s: Pick<StoreMapRow, "store_code" | "short_name" | "store_name">) => `${s.store_code} ${String(s.short_name || s.store_name || "").trim()}`.trim();

/** 版本字串（資料庫 timestamptz 的 ISO 文字）：原樣傳回資料庫比對，不經過 Date（會丟掉微秒）。 */
function parseVersion(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  const s = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/.test(s) || Number.isNaN(new Date(s).getTime())) throw new Error("版本資訊格式錯誤，請重新載入後再儲存");
  return s;
}
/** POST buyer-companies/:id/stores：{ store_ids, confirm_move?, expected_version? }。 */
export function validateBuyerStoresPayload(raw: Record<string, any>) {
  for (const k of Object.keys(raw)) if (!["store_ids", "confirm_move", "expected_version"].includes(k)) throw new Error(`不支援的欄位：${k}`);
  if (!Array.isArray(raw.store_ids)) throw new Error("請提供適用門市清單（可以是空的）");
  if (raw.store_ids.length > MAX_STORES_PER_SAVE) throw new Error(`一次最多設定 ${MAX_STORES_PER_SAVE} 間門市`);
  const ids = raw.store_ids.map((x: unknown, i: number) => {
    const s = String(x ?? "").trim();
    if (!isUuid(s)) throw new Error(`第 ${i + 1} 間門市格式錯誤`);
    return s.toLowerCase();
  });
  if (raw.confirm_move !== undefined && typeof raw.confirm_move !== "boolean") throw new Error("確認搬移的選項格式錯誤");
  return { store_ids: Array.from(new Set(ids)), confirm_move: raw.confirm_move === true, expected_version: parseVersion(raw.expected_version) };
}

/** POST buyer-companies/stores/reapply：{ company_id, store_ids?, from_month?, dry_run? }。dry_run 預設 true（先試算）。 */
export function parseReapplyPayload(raw: Record<string, any>) {
  for (const k of Object.keys(raw)) if (!["company_id", "store_ids", "from_month", "dry_run"].includes(k)) throw new Error(`不支援的欄位：${k}`);
  const company = String(raw.company_id ?? "").trim();
  if (!isUuid(company)) throw new Error("請選擇買受人公司");
  let storeIds: string[] | null = null;
  if (raw.store_ids !== undefined && raw.store_ids !== null) {
    if (!Array.isArray(raw.store_ids)) throw new Error("門市清單格式錯誤");
    if (raw.store_ids.length > MAX_STORES_PER_SAVE) throw new Error(`一次最多 ${MAX_STORES_PER_SAVE} 間門市`);
    storeIds = Array.from(new Set(raw.store_ids.map((x: unknown, i: number) => {
      const s = String(x ?? "").trim();
      if (!isUuid(s)) throw new Error(`第 ${i + 1} 間門市格式錯誤`);
      return s.toLowerCase();
    })));
  }
  let fromMonth: string | null = null;
  const fm = String(raw.from_month ?? "").trim();
  if (fm) {
    if (!/^\d{4}-(0[1-9]|1[0-2])(-01)?$/.test(fm)) throw new Error("起始月份格式要是 YYYY-MM");
    fromMonth = `${fm.slice(0, 7)}-01`;
  }
  if (raw.dry_run !== undefined && typeof raw.dry_run !== "boolean") throw new Error("試算選項格式錯誤");
  return { company_id: company, store_ids: storeIds, from_month: fromMonth, dry_run: raw.dry_run !== false };
}

/** 清單篩選：關鍵字（門市代號或名稱）＋「只看尚未設定的加盟店」。 */
export function filterStoreRows<T extends StoreMapRow>(rows: ReadonlyArray<T>, q: string, onlyUnmappedFranchise: boolean): T[] {
  const kw = String(q ?? "").trim().toLowerCase();
  return rows.filter((s) => {
    if (onlyUnmappedFranchise && !(s.is_active && s.is_franchise && !s.buyer_company_id)) return false;
    if (!kw) return true;
    return `${s.store_code} ${s.short_name ?? ""} ${s.store_name ?? ""}`.toLowerCase().indexOf(kw) >= 0;
  });
}
/** 搬移確認文字（STORE_ALREADY_MAPPED 的 conflicts）。 */
export function moveConfirmText(conflicts: ReadonlyArray<{ store_code: string; short_name?: string | null; company_name?: string | null }>, targetName: string): string {
  const list = conflicts.map((c) => `${c.store_code} ${c.short_name ?? ""}（目前：${c.company_name ?? "別家公司"}）`.replace(/\s+/g, " ")).join("、");
  return `這些門市目前對應別家買受人公司，確定改成「${targetName}」？${list}`;
}
/** 一併改歷史帳單時，試算張數超過這個數字就要使用者再確認一次（過去月份的報表數字會跟著變）。 */
export const REAPPLY_BIG_COUNT = 50;
export type ReapplyData = {
  count: number; updated?: number; dry_run?: boolean; skipped_draft_count?: number; skipped_draft_requests?: string[]; skipped_locked_count?: number;
  by_store?: Array<{ store_id: string; store_code: string; short_name: string; count: number }>;
};
/** 試算結果說明（試算只看勾選的門市，不要求已儲存）。 */
export function reapplyDryText(d: ReapplyData): string {
  const parts = [`會有 ${d.count} 張尚未請款的歷史帳單改成這家買受人`];
  if (d.skipped_draft_count) parts.push(`另有 ${d.skipped_draft_count} 張在草稿請款單內不會更動（${(d.skipped_draft_requests || []).join("、")}）`);
  if (d.skipped_locked_count) parts.push(`${d.skipped_locked_count} 張在已送出或已付款的請款單內已鎖定`);
  return parts.join("；") + "。";
}
/** 重新套用到歷史帳單的結果說明。 */
export function reapplyResultText(d: { count?: number; updated?: number; skipped_draft_count?: number; skipped_draft_requests?: string[]; skipped_locked_count?: number }): string {
  const parts = [`已把 ${d.updated ?? d.count ?? 0} 張尚未請款的歷史帳單改成這家買受人`];
  if (d.skipped_draft_count) parts.push(`另有 ${d.skipped_draft_count} 張在草稿請款單內沒有更動（${(d.skipped_draft_requests || []).join("、")}），請先把它們從請款單移出再重新套用`);
  if (d.skipped_locked_count) parts.push(`${d.skipped_locked_count} 張已在已送出或已付款的請款單內，已鎖定不更動`);
  return parts.join("；");
}
