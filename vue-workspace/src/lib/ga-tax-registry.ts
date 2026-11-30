// 統編官方查核（畫面層）：輸入滿 8 碼自動查（防抖、序號防舊回應覆蓋）、檢查碼先在本機判斷、帶入規則（只填空白欄位）。
// 規則在 lib/workspace/general-affairs/tax-registry-rules.ts（伺服端與頁面共用）；政府 API 只能由伺服器查，這裡呼叫 GET general-affairs/tax-registry/{ban}。
import { onBeforeUnmount, reactive, watch, type Ref } from "vue";
import { ApiError, api } from "../api";
import { useLatest } from "./ga";
import {
  REGISTRY_LABELS, REGISTRY_SOURCE_LABELS, banChecksumOk, cleanBan, emptyLookup, isCompleteBan, lookupSummary, namesMatchOfficial, parseTwAddress, registryBadge,
  type RegistryLookup, type RegistryTone,
} from "../../../lib/workspace/general-affairs/tax-registry-rules";

export { REGISTRY_LABELS, REGISTRY_SOURCE_LABELS, banChecksumOk, cleanBan, isCompleteBan, lookupSummary, namesMatchOfficial, registryBadge };
export type { RegistryLookup, RegistryTone };

/** 即時查核狀態：idle（還沒滿 8 碼，或沒有查詢權限）、loading、done（有結果）、failed（API 失敗或政府網站連不上，不影響儲存）。 */
export type RegistryCheckState = { phase: "idle" | "loading" | "done" | "failed"; lookup: RegistryLookup | null; ban: string };

export const REGISTRY_DEBOUNCE_MS = 400;

/** 監看統編欄位：滿 8 碼才查；檢查碼不對不連網直接給 CHECKSUM_INVALID；每次輸入都讓舊請求作廢。 */
export function useTaxRegistryCheck(
  source: Ref<string>,
  opts: {
    enabled?: () => boolean;
    /** 查到結果。changed＝目前統編和資料原本的統編（baseline）不同（新增、或使用者改了統編）；沒改統編的既有資料只顯示提示，呼叫端不要帶入欄位，免得使用者沒動手欄位就被填了。 */
    onResult?: (lookup: RegistryLookup, changed: boolean) => void;
    /** 統編一變（重新查之前）先清掉上一個統編留下的畫面提示。 */
    onReset?: () => void;
    /** 資料原本的統編（編輯既有資料時）；新增時不傳。 */
    baseline?: () => string | null | undefined;
    debounceMs?: number;
  } = {},
) {
  const state = reactive<RegistryCheckState>({ phase: "idle", lookup: null, ban: "" });
  const latest = useLatest();
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function run(ban: string, n: number) {
    try {
      const res = await api<{ data: RegistryLookup }>(`general-affairs/tax-registry/${ban}`);
      if (!latest.isLatest(n)) return;
      state.lookup = res.data;
      state.phase = "done";
      opts.onResult?.(res.data, cleanBan(opts.baseline?.() ?? "") !== ban);
    } catch (e) {
      if (!latest.isLatest(n)) return;
      state.lookup = null;
      // 沒有查詢權限（403）不是「政府網站連不上」：不顯示提示，也不影響儲存。
      state.phase = e instanceof ApiError && e.status === 403 ? "idle" : "failed";
    }
  }
  function check(raw: string) {
    clearTimeout(timer);
    const n = latest.next();
    opts.onReset?.();
    const ban = cleanBan(raw);
    state.ban = ban;
    state.lookup = null;
    if (opts.enabled && !opts.enabled()) { state.phase = "idle"; return; }
    if (!isCompleteBan(ban)) { state.phase = "idle"; return; }
    if (!banChecksumOk(ban)) {
      state.phase = "done";
      state.lookup = emptyLookup(ban, "CHECKSUM_INVALID");
      return;
    }
    state.phase = "loading";
    timer = setTimeout(() => void run(ban, n), opts.debounceMs ?? REGISTRY_DEBOUNCE_MS);
  }
  watch(source, (v) => check(v ?? ""), { immediate: true });
  onBeforeUnmount(() => { clearTimeout(timer); latest.next(); });
  return { state, check };
}

/**
 * 帶入規則：只填空白欄位，不覆蓋已填的；回傳實際被填的欄位名稱（給畫面提示）。
 * 只有「官方有登記」（FOUND 或 DISSOLVED）才帶入；查無、連不上、檢查碼錯誤都不動欄位。
 */
export function fillBlanks<T extends Record<string, any>>(form: T, lookup: RegistryLookup | null, map: { name?: keyof T; billing_title?: keyof T; address?: keyof T; billing_address?: keyof T; city?: keyof T; district?: keyof T }): string[] {
  if (!lookup || (lookup.status !== "FOUND" && lookup.status !== "DISSOLVED")) return [];
  const filled: string[] = [];
  const blank = (k: keyof T | undefined) => !!k && !String(form[k] ?? "").trim();
  const put = (k: keyof T | undefined, v: string | null, label: string) => {
    if (!v || !blank(k)) return;
    (form as any)[k as string] = v;
    filled.push(label);
  };
  put(map.name, lookup.name, "名稱");
  put(map.billing_title, lookup.name, "發票抬頭");
  put(map.address, lookup.address, "地址");
  put(map.billing_address, lookup.address, "發票地址");
  const parsed = parseTwAddress(lookup.address);
  put(map.city, parsed?.city || null, "縣市");
  put(map.district, parsed?.district || null, "行政區");
  return filled;
}

/** 名稱是否與官方不符（只有官方有查到才比；欄位全空時不算不符，由帶入處理）。 */
export function nameMismatch(lookup: RegistryLookup | null, mine: { name?: string | null; billing_title?: string | null; alias?: string | null }): boolean {
  if (!lookup || (lookup.status !== "FOUND" && lookup.status !== "DISSOLVED")) return false;
  const filledAny = [mine.name, mine.billing_title, mine.alias].some((x) => String(x ?? "").trim());
  if (!filledAny) return false;
  return !namesMatchOfficial(lookup, mine);
}
