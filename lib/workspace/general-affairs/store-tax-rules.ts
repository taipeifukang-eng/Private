// 閉店門市水電帳單、門市統編歷史、歇業提醒的純規則（總務第一期 D 組，規格 ga-phase1-spec.md 第 2.4 節）。
// 資料庫函式 ga_ws_ub_save 與這裡用同一套判斷：伺服端 API 用這裡把官方查核結果轉成 tax_check，畫面用這裡的文字與判斷。不含 Next.js 與資料庫相依。
import { banChecksumOk, cleanBan, isCompleteBan, lookupSummary, type RegistryLookup } from "./tax-registry-rules";

/** 歇業查核結果（寫進 ga_utility_bills.dissolved_check_status）。 */
export const TAX_CHECK_STATUSES = ["ACTIVE", "DISSOLVED", "UNKNOWN", "NOT_FOUND"] as const;
export type TaxCheckStatus = (typeof TAX_CHECK_STATUSES)[number];
export const TAX_CHECK_LABELS: Record<TaxCheckStatus, string> = {
  ACTIVE: "營業中",
  DISSOLVED: "已歇業",
  UNKNOWN: "暫時無法查核",
  NOT_FOUND: "查無資料",
};

/** 提醒文字（定案 #7，原字照用）。 */
export const TAX_DISSOLVED_MESSAGE = "此統一編號已經歇業，請評估是否使用";
export const TAX_ACK_LABEL = "我已評估";
export const TAX_NOT_STORE_HISTORY_MESSAGE = "這個統一編號不是這間門市用過的，請改選，或先到門市沿革補登";
export const TAX_CHECK_UNAVAILABLE_MESSAGE = "暫時無法查核這個統一編號是否歇業（不影響儲存，請自行確認）";
export const TAX_CHECK_NOT_FOUND_MESSAGE = "查無這個統一編號的登記資料（舊組織也可能查無，不影響儲存，請自行確認）";
export const CLOSED_STORE_LABEL = "已閉店";

/** 官方查核結果 → 帳單存的查核狀態。查不到網路、檢查碼錯誤一律視為「暫時無法查核」（不擋）。「撤銷歇業」「復業」已在 lookup 判斷時排除（見 tax-registry-rules 的 isDissolvedDesc）。 */
export function checkStatusOf(lookup: Pick<RegistryLookup, "status"> | null | undefined): TaxCheckStatus {
  switch (lookup?.status) {
    case "FOUND": return "ACTIVE";
    case "DISSOLVED": return "DISSOLVED";
    case "NOT_FOUND": return "NOT_FOUND";
    default: return "UNKNOWN";
  }
}

/** 給資料庫的 tax_check 物件（status、summary、lookup）。summary 是畫面用的一句話，資料庫最多留 200 字。 */
export function buildTaxCheck(lookup: RegistryLookup): { status: TaxCheckStatus; summary: string; lookup: RegistryLookup } {
  const status = checkStatusOf(lookup);
  const text = status === "UNKNOWN" ? TAX_CHECK_UNAVAILABLE_MESSAGE : status === "NOT_FOUND" ? TAX_CHECK_NOT_FOUND_MESSAGE : lookupSummary(lookup).text;
  return { status, summary: text.slice(0, 200), lookup };
}

export type ClosedStoreInput = {
  /** 帳單的門市是否使用中（沒有門市、其他據點傳 true：不適用閉店規則）。 */
  storeActive: boolean;
  /** 這次儲存是否是「新增、換門市、換買受人」（原本就存在、這些都沒變的閉店門市帳單不重查）。 */
  changed: boolean;
  /** 有效買受人的統編（買受人不存在或沒有統編傳 null）。 */
  taxId: string | null;
  /** 該門市統編歷史中所有統編。 */
  historyTaxIds: readonly string[];
  /** 官方查核結果；還沒查傳 null。 */
  check: TaxCheckStatus | null;
  /** 使用者是否勾了「我已評估」。 */
  acked: boolean;
};
export type ClosedStoreDecision =
  | { kind: "NOT_APPLICABLE" }
  | { kind: "NOT_STORE_HISTORY"; code: "TAX_ID_NOT_STORE_HISTORY"; message: string }
  | { kind: "CHECK_NEEDED"; code: "TAX_CHECK_NEEDED" }
  | { kind: "DISSOLVED_NEEDS_ACK"; code: "TAX_ID_DISSOLVED"; message: string }
  | { kind: "OK"; check: TaxCheckStatus; warning: "TAX_CHECK_UNAVAILABLE" | "TAX_CHECK_NOT_FOUND" | null; recordAck: boolean };

/** 閉店門市帳單的判斷（與 ga_ws_ub_save 的 P1D 區塊同一套）：不適用 → 統編不在歷史 → 還沒查 → 歇業沒勾評估 → 通過。 */
export function decideClosedStoreBill(i: ClosedStoreInput): ClosedStoreDecision {
  if (i.storeActive || !i.changed) return { kind: "NOT_APPLICABLE" };
  const ban = cleanBan(i.taxId ?? "");
  if (!ban || !i.historyTaxIds.map(cleanBan).includes(ban)) return { kind: "NOT_STORE_HISTORY", code: "TAX_ID_NOT_STORE_HISTORY", message: TAX_NOT_STORE_HISTORY_MESSAGE };
  if (!i.check) return { kind: "CHECK_NEEDED", code: "TAX_CHECK_NEEDED" };
  if (i.check === "DISSOLVED" && !i.acked) return { kind: "DISSOLVED_NEEDS_ACK", code: "TAX_ID_DISSOLVED", message: TAX_DISSOLVED_MESSAGE };
  return { kind: "OK", check: i.check, warning: i.check === "UNKNOWN" ? "TAX_CHECK_UNAVAILABLE" : i.check === "NOT_FOUND" ? "TAX_CHECK_NOT_FOUND" : null, recordAck: i.check === "DISSOLVED" };
}

// ---------------------------------------------------------------- 統編欄位（搬遷與補登）
/** 統編輸入檢查：空白合法（回 null）；有填要 8 碼數字且通過檢查碼。回傳整理後的統編與白話問題。 */
export function checkTaxIdInput(raw: unknown, label = "統一編號"): { value: string | null; problem: string | null } {
  const ban = cleanBan(raw);
  if (!ban) return { value: null, problem: null };
  if (!isCompleteBan(ban)) return { value: ban, problem: `${label}要是 8 碼數字` };
  if (!banChecksumOk(ban)) return { value: ban, problem: `${label} ${ban} 的檢查碼錯誤，請確認是否輸入正確` };
  return { value: ban, problem: null };
}

export const STORE_TAX_SOURCE_LABELS: Record<string, string> = { RELOCATION: "搬遷填寫", BUYER_MAP: "買受人對照", MANUAL: "手動補登" };
/** 使用區間文字：「2024-03-01～2025-06-30」「～2025-06-30」「2025-07-01 起（使用中）」。 */
export function taxPeriodText(from: string | null | undefined, to: string | null | undefined): string {
  const f = from ? String(from).slice(0, 10) : "";
  const t = to ? String(to).slice(0, 10) : "";
  if (!t) return f ? `${f} 起（使用中）` : "使用中";
  return `${f || "（起日不詳）"}～${t}`;
}

/** 搬遷影響提示（改對照前先講清楚：只影響之後新建的帳單與請款單）。 */
export const RELOCATION_TAX_IMPACT_NOTE = "更新買受人對照後，只影響之後新建的水電帳單與請款單；已建立的帳單與請款單不會回頭修改。";

// 兩段式儲存：先不帶查核結果送一次；資料庫回「需要查核」（needed 回傳統編）才查統編，再帶著結果送第二次。
// 節流或查詢拋錯都當作暫時無法查核，不擋儲存。抽成純函式方便注入假的查詢與節流做測試。
export async function saveWithTaxCheck<T>(
  call: (extra: Record<string, unknown>) => Promise<T>,
  tools: { needed: (e: unknown) => string | null; throttle: () => void; lookup: (ban: string) => Promise<RegistryLookup>; unavailable: (ban: string) => RegistryLookup },
): Promise<T> {
  try {
    return await call({});
  } catch (e) {
    const ban = tools.needed(e);
    if (ban === null) throw e;
    let lookup = tools.unavailable(ban);
    try {
      tools.throttle();
      lookup = await tools.lookup(ban);
    } catch { /* 節流或查詢失敗都當作暫時無法查核，不擋儲存 */ }
    return call({ tax_check: buildTaxCheck(lookup) });
  }
}
