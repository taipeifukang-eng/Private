// 新增水電帳單「自動帶入」規則（純函式；伺服端 API 與頁面共用，單元測試直接引用）。
// 對應資料庫 ga_ws_ub_autofill：同據點（有門市比 store_id，其他據點比正規化名稱）、同費用類型、未刪除；回最近一筆帳單的繳費單位，以及曾填過的識別號碼清單（各號碼最近一筆的帶入欄位）。
import { isUuid } from "./rules";
import { isExpenseType } from "./utility-bill-rules";

export type AutofillLastPayee = { vendor_id: string; vendor_name: string; tax_id: string | null; source_bill_id: string; source_billing_month: string };
export type AutofillIdentifier = {
  service_identifier: string; billing_month: string; bill_id: string; bill_count: number;
  payee_vendor_id: string | null; payee_vendor_name: string | null; payee_tax_id: string | null;
  account_number: string | null; service_label: string | null; equipment_serial: string | null;
  /** 該號碼最近一筆帳單的買受人（公司已停用則三欄都是 null）；舊回應沒有這三欄。 */
  buyer_company_id?: string | null; buyer_name?: string | null; buyer_tax_id?: string | null;
};
export type AutofillBuyer = { company_id: string; name: string; tax_id: string };
/** store_buyer：這間門市的預設買受人；default_buyer：公司預設（都只含啟用中的公司）；舊回應沒有這兩欄。 */
export type AutofillData = { last_payee: AutofillLastPayee | null; identifiers: AutofillIdentifier[]; store_buyer?: AutofillBuyer | null; default_buyer?: AutofillBuyer | null };

/** 讀「自動帶入」的查詢參數整形（GET utility-bills/autofill）。據點二擇一：store_id（門市）或 location_name（其他據點）；費用類型必填。 */
export function parseAutofillParams(params: URLSearchParams): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const type = (params.get("expense_type") || "").trim().toUpperCase();
  if (!isExpenseType(type)) throw new Error("請選擇費用類型");
  out.expense_type = type;
  const store = (params.get("store_id") || "").trim();
  const loc = (params.get("location_name") || "").trim();
  if (store) {
    if (!isUuid(store)) throw new Error("據點格式錯誤");
    out.store_id = store;
  } else if (loc) {
    out.location_name = loc.slice(0, 120);
  } else {
    throw new Error("請選擇據點");
  }
  const exclude = (params.get("exclude_id") || "").trim();
  if (exclude) {
    if (!isUuid(exclude)) throw new Error("帳單 id 格式錯誤");
    out.exclude_id = exclude;
  }
  return out;
}

/** 繳費單位下拉每一項的顯示文字：有統一編號「台灣電力公司（03795904）」，沒有就只顯示名稱。 */
export function payeeLabel(p: { name?: string | null; tax_id?: string | null } | null | undefined): string {
  const name = String(p?.name ?? "").trim();
  const tax = String(p?.tax_id ?? "").trim();
  return tax ? `${name}（${tax}）` : name;
}

// ---- 以下為前端表單的「帶入衝突規則」純函式（頁面與單元測試共用；不依賴 Vue） ----
/** 繳費單位目前的來源：none＝還沒指定、last＝依上一筆帳單帶入、ident＝由所選號碼帶出、manual＝使用者手動選過（之後不再自動覆蓋）。 */
export type PayeeSource = "none" | "last" | "ident" | "manual";
export type PayeeState = { value: string; source: PayeeSource };

function inList(id: string | null | undefined, validIds: ReadonlyArray<string>): id is string {
  return !!id && validIds.indexOf(id) >= 0;
}

/**
 * C1：依「同據點同類型最近一筆」帶入繳費單位。
 * 手動選過、或已由號碼帶出的不覆蓋；找不到（或已停用、不在公用事業清單）時，若目前是上一次自動帶入的值就清掉，其餘不動。
 */
export function applyLastPayee(state: PayeeState, last: AutofillLastPayee | null, validIds: ReadonlyArray<string>): PayeeState {
  if (state.source === "manual" || state.source === "ident") return state;
  if (last && inList(last.vendor_id, validIds)) return { value: last.vendor_id, source: "last" };
  if (state.source === "last") return { value: "", source: "none" };
  return state;
}

/**
 * C4：選了某個號碼，其繳費單位覆蓋 C1 的預設，但不覆蓋使用者手動選的。
 * 該號碼沒有可用的繳費單位（停用或不在清單）時不動。
 */
export function applyIdentifierPayee(state: PayeeState, ident: Pick<AutofillIdentifier, "payee_vendor_id"> | null, validIds: ReadonlyArray<string>): PayeeState {
  if (state.source === "manual") return state;
  if (ident && inList(ident.payee_vendor_id, validIds)) return { value: ident.payee_vendor_id, source: "ident" };
  return state;
}

/**
 * C4：客戶帳號、線路名稱、設備序號等欄位只在「空白或仍是自動帶入值」時才填，不覆蓋手動輸入。
 * applied 是上一次自動帶入的值（沒帶過為空字串）；next 是這次要帶的值（沒有為空）。回傳新值與新的 applied。
 */
export function mergeAutoField(current: string, applied: string, next: string | null | undefined): { value: string; applied: string } {
  const cur = String(current ?? "");
  const nx = String(next ?? "");
  if (cur === "" || cur === applied) return { value: nx, applied: nx };
  return { value: cur, applied };
}

/** 號碼清單依輸入文字篩選（不分大小寫、含即可）；輸入為空時列全部。 */
export function filterIdentifiers(list: ReadonlyArray<AutofillIdentifier>, typed: string): AutofillIdentifier[] {
  const q = String(typed ?? "").trim().toLowerCase();
  const out: AutofillIdentifier[] = [];
  for (let i = 0; i < list.length; i += 1) if (!q || list[i].service_identifier.toLowerCase().indexOf(q) >= 0) out.push(list[i]);
  return out;
}

/** 號碼清單每一項的附註：「繳費單位・最近帳單月份」（沒有繳費單位只顯示月份）。 */
export function identifierHint(i: Pick<AutofillIdentifier, "payee_vendor_name" | "billing_month">): string {
  const month = String(i.billing_month ?? "").slice(0, 7);
  const name = String(i.payee_vendor_name ?? "").trim();
  return [name, month].filter(Boolean).join("・");
}

/**
 * B2：送出時的供應商名稱（表單已不再有供應商欄）＝所選繳費單位的名稱；未指定繳費單位時為空。
 * 編輯既有帳單且繳費單位沒變時沿用原值（舊資料的供應商文字不被悄悄改掉，也不會觸發已繳帳單的二次確認）。
 */
export function providerNameFor(opts: { payeeId: string; payeeName: string | null; isNew: boolean; originalPayeeId: string | null; originalProvider: string | null }): string {
  if (!opts.isNew && (opts.originalPayeeId || "") === (opts.payeeId || "")) return String(opts.originalProvider ?? "").trim();
  return opts.payeeId ? String(opts.payeeName ?? "").trim() : "";
}
