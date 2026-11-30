// 水電請款依買受人拆單（ga-ub-buyer-split）規則（純函式，無資料庫相依；API、Vue 頁面與單元測試共用）。
// 內容：帳單表單的買受人自動帶入優先序、依買受人分組與預覽文字、一次建立多張的輸入驗證、帳單儲存的買受人欄位、報表篩選參數與說明。
// 與資料庫對齊：帳單買受人 NULL＝公司預設（ga_ub_effective_buyer）；帶入順序「同號碼上一筆 → 門市預設 → 公司預設」；手動改過的不被覆蓋。
// 不改買受人公司維護的規則檔（buyer-company-rules.ts，統編查核那批在用）。
import { isUuid } from "./rules";
import { validateUtilityCreatePayload } from "./utility-payment-rules";
import { BILL_BUYER_MISMATCH_HINT, buyerMismatchMessage } from "./utility-buyer-messages";

// ---------------------------------------------------------------- 帳單表單：買受人自動帶入
/** 買受人目前的來源：none＝還沒帶、default＝公司預設、store＝門市預設、ident＝依所選號碼上一筆帳單、manual＝使用者手動選過（之後不再自動覆蓋）。 */
export type BuyerSource = "none" | "default" | "store" | "ident" | "manual";
export type BuyerState = { value: string; source: BuyerSource };
export type BuyerLite = { company_id: string; name: string; tax_id: string };

const inList = (id: string | null | undefined, validIds: ReadonlyArray<string>): id is string => !!id && validIds.indexOf(id) >= 0;

/**
 * 底層預設：門市預設買受人 ＞ 公司預設。手動選過、或已由號碼帶出的不覆蓋。
 * 兩者都找不到可用的公司（已停用或不在清單）時，若目前是上一次自動帶入的值（store／default）就清成 none，其餘不動。
 */
export function applyBaseBuyer(state: BuyerState, store: BuyerLite | null | undefined, def: BuyerLite | null | undefined, validIds: ReadonlyArray<string>): BuyerState {
  if (state.source === "manual" || state.source === "ident") return state;
  if (store && inList(store.company_id, validIds)) return { value: store.company_id, source: "store" };
  if (def && inList(def.company_id, validIds)) return { value: def.company_id, source: "default" };
  if (state.source === "store" || state.source === "default") return { value: "", source: "none" };
  return state;
}

/**
 * 選了某個號碼：該號碼上一筆帳單的買受人（需啟用中）覆蓋底層預設，但不覆蓋手動選的。
 * 該號碼沒有可用的買受人 → 退回底層預設（門市預設或公司預設），不是保留原本由號碼帶出的舊值。
 */
export function applyIdentifierBuyer(
  state: BuyerState,
  ident: { buyer_company_id?: string | null } | null | undefined,
  store: BuyerLite | null | undefined,
  def: BuyerLite | null | undefined,
  validIds: ReadonlyArray<string>,
): BuyerState {
  if (state.source === "manual") return state;
  if (ident && inList(ident.buyer_company_id, validIds)) return { value: ident.buyer_company_id as string, source: "ident" };
  const start: BuyerState = state.source === "ident" ? { value: "", source: "none" } : state;
  return applyBaseBuyer(start, store, def, validIds);
}

/** 顯示文字：「富康活力醫藥股份有限公司（12345678）」。 */
export function buyerLabel(c: { name?: string | null; tax_id?: string | null } | null | undefined): string {
  if (!c) return "";
  const name = String(c.name ?? "").trim();
  const tax = String(c.tax_id ?? "").trim();
  if (!name) return "";
  return tax ? `${name}（${tax}）` : name;
}
/** 帶入來源的白話說明（空字串＝不顯示）。 */
export function buyerHint(source: BuyerSource): string {
  if (source === "ident") return "依同號碼上一筆帳單帶入";
  if (source === "store") return "依門市預設買受人";
  if (source === "default") return "公司預設買受人";
  return "";
}
/** 號碼上一筆帳單的買受人與門市設定的買受人不同時的提醒（規格順序是號碼優先，所以只提醒、由使用者決定要不要改成門市設定的）。 */
export const identStoreMismatchText = (storeName: string, identName: string) =>
  `這間門市已設定買受人「${storeName}」，但這個號碼上一筆帳單是「${identName}」，目前已依號碼帶入「${identName}」；若這筆應該請款給「${storeName}」，請按右側的按鈕改用門市設定的買受人`;
/** 帳單在草稿請款單內時買受人不能單獨改（買受人必須和請款單一致）的說明。 */
export const draftBuyerLockedText = (prNo: string) =>
  `這筆帳單已在請款單 ${prNo} 的草稿內，買受人必須和請款單一致，所以不能直接改；要換買受人請先到請款單把這張帳單移出，再回來修改。`;
/** 加盟店尚未設定門市買受人的提醒文字。 */
export const FRANCHISE_UNMAPPED_WARN = "這間是加盟店，尚未設定門市買受人，將使用公司預設；請總務到「請款設定 → 買受人公司 → 適用門市」設定";

// ---------------------------------------------------------------- 依買受人分組與預覽
export type BuyerBill = { id: string; buyer_company_id?: string | null; buyer_name?: string | null; buyer_tax_id?: string | null; amount?: number | string | null };
export type BuyerGroup = { buyer_company_id: string | null; name: string; tax_id: string; bill_ids: string[]; bill_count: number; amount: number };
/**
 * 把要請款的帳單依買受人分組。order 是伺服端的買受人順序（候選清單回的 groups：預設公司、排序、建立時間；沒有買受人的最後），
 * 不在 order 內的買受人排在後面（依名稱）；組內帳單依 id 排序。與資料庫一次建立多張的順序一致。
 */
export function groupBillsByBuyer(bills: ReadonlyArray<BuyerBill>, order: ReadonlyArray<string | null> = []): BuyerGroup[] {
  const map = new Map<string, BuyerGroup>();
  for (const b of bills) {
    const key = b.buyer_company_id ?? "";
    let g = map.get(key);
    if (!g) {
      g = { buyer_company_id: b.buyer_company_id ?? null, name: String(b.buyer_name ?? "").trim(), tax_id: String(b.buyer_tax_id ?? "").trim(), bill_ids: [], bill_count: 0, amount: 0 };
      map.set(key, g);
    }
    g.bill_ids.push(b.id);
    g.bill_count += 1;
    g.amount += Number(b.amount) || 0;
  }
  const rank = (g: BuyerGroup) => {
    if (g.buyer_company_id === null) return Number.MAX_SAFE_INTEGER;
    const i = order.indexOf(g.buyer_company_id);
    return i >= 0 ? i : Number.MAX_SAFE_INTEGER - 1;
  };
  const out = Array.from(map.values());
  for (const g of out) g.bill_ids.sort();
  out.sort((a, b) => rank(a) - rank(b) || (rank(a) >= Number.MAX_SAFE_INTEGER - 1 ? a.name.localeCompare(b.name, "zh-Hant") : 0));
  return out;
}
// 金額格式與請款頁其他金額一致（$5,000）。
export const money = (n: number) => `$${Math.round(Number(n) || 0).toLocaleString("en-US")}`;
/** 預覽文字：「將產生 3 張請款單：A 8 張 NT$80,000、B 1 張 NT$10,000、C 1 張 NT$10,000」。 */
export function splitPreviewText(groups: ReadonlyArray<Pick<BuyerGroup, "name" | "bill_count" | "amount">>): string {
  if (!groups.length) return "";
  const parts = groups.map((g) => `${g.name || "（未指定買受人）"} ${g.bill_count} 張 ${money(g.amount)}`);
  return `將產生 ${groups.length} 張請款單：${parts.join("、")}`;
}
/** 拆單時共同設定套用到每一張的說明（預覽下方一行）。 */
export const SPLIT_SHARED_NOTE = "預計付款日、備註、同仁代墊與「送出後自動標記已繳」的設定，會套用到每一張請款單";

// ---------------------------------------------------------------- 錯誤與提示
export { BILL_BUYER_MISMATCH_HINT, buyerMismatchMessage };

// ---------------------------------------------------------------- 一次建立多張請款單的輸入驗證
/** POST payment-requests/utility-batch：與單張建立相同的欄位，但不接受買受人（買受人依帳單決定）。 */
export function validateUtilityBatchPayload(raw: Record<string, any>) {
  if ("buyer_company_id" in raw) throw new Error("拆單建立時買受人依帳單決定，不能另外指定");
  const { source: _source, ...rest } = raw;
  return validateUtilityCreatePayload(rest);
}

// ---------------------------------------------------------------- 帳單儲存的買受人欄位
/** 帳單儲存時的買受人欄位：沒帶或空字串＝不帶（新增由伺服端依序決定，編輯不動）；有值驗 uuid。 */
export function pickBuyerField(body: Record<string, unknown>): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(body, "buyer_company_id")) return {};
  const v = body.buyer_company_id;
  if (v === null || v === undefined || String(v).trim() === "") return {};
  const s = String(v).trim();
  if (!isUuid(s)) throw new Error("買受人格式錯誤");
  return { buyer_company_id: s };
}

// ---------------------------------------------------------------- 報表篩選
export type ReportFilters = { buyer: string | null; excludeFranchise: boolean };
/** 報表的買受人篩選與排除加盟店。parseReportParams 不動（舊測試依賴），篩選另外解析。 */
export function parseReportFilters(params: URLSearchParams): ReportFilters {
  const buyer = (params.get("buyer_company_id") || "").trim();
  if (buyer && !isUuid(buyer)) throw new Error("買受人篩選格式錯誤");
  const ex = (params.get("exclude_franchise") || "").trim().toLowerCase();
  if (ex && !["1", "true", "0", "false"].includes(ex)) throw new Error("排除加盟店的參數錯誤");
  return { buyer: buyer || null, excludeFranchise: ex === "1" || ex === "true" };
}
export const hasReportFilters = (f: ReportFilters) => !!f.buyer || f.excludeFranchise;
/** 傳給資料庫 _ex 函式的參數。 */
export const reportFilterArgs = (f: ReportFilters) => ({ p_buyer: f.buyer, p_exclude_franchise: f.excludeFranchise });
/** Excel 最後一列的篩選說明（沒有篩選回空字串）。 */
export function reportFilterNote(f: ReportFilters, buyerName?: string | null): string {
  const parts: string[] = [];
  // 買受人名稱查不到時（清單載入失敗）不要把 uuid 顯示給人看。
  if (f.buyer) parts.push(buyerName ? `買受人＝${buyerName}` : "已指定買受人");
  if (f.excludeFranchise) parts.push("已排除加盟店");
  return parts.length ? `篩選：${parts.join("；")}` : "";
}
/** 檔名後綴：「-買受人名稱」「-排除加盟」。 */
export function reportFileSuffix(f: ReportFilters, buyerName?: string | null): string {
  const parts: string[] = [];
  if (f.buyer) parts.push(String(buyerName || "").replace(/[\\/:*?"<>|\s]+/g, "") || "買受人");
  if (f.excludeFranchise) parts.push("排除加盟");
  return parts.length ? `-${parts.join("-")}` : "";
}
