// 第一期 C 組：請款明細的「使用單位」與「費用類別」選項（門市＋總部部門、費用類別清單）。
// 選項各載入一次（模組內快取）；費用類別設定視窗儲存後呼叫 reloadDims() 重新載入。
import { ref } from "vue";
import { api } from "../api";
import type { ExpenseCategory, UsageUnitOptions } from "./ga-payments";

const units = ref<UsageUnitOptions>({ stores: [], departments: [] });
const categories = ref<ExpenseCategory[]>([]);
const loaded = ref(false);
let inflight: Promise<void> | null = null;

async function fetchAll() {
  const [u, c] = await Promise.all([
    api<{ data: UsageUnitOptions }>("general-affairs/payment-requests/usage-units"),
    api<{ data: ExpenseCategory[] }>("general-affairs/payment-requests/expense-categories"),
  ]);
  units.value = u.data ?? { stores: [], departments: [] };
  categories.value = c.data ?? [];
  loaded.value = true;
}
/** 載入選項（只在第一次真的呼叫；force 時重新載入）。失敗不丟錯：選項是空的，表單仍可用、送簽時伺服端會擋。 */
export function loadDims(force = false): Promise<void> {
  if (loaded.value && !force) return Promise.resolve();
  if (!inflight) inflight = fetchAll().catch(() => undefined).finally(() => { inflight = null; });
  return inflight;
}
export const reloadDims = () => loadDims(true);
export function useDimOptions() {
  void loadDims();
  return { units, categories, loaded };
}
/** 依代碼找費用類別 id（預設值用）；找不到或已停用回空字串。 */
export function categoryIdByCode(code: string | null | undefined): string {
  if (!code) return "";
  return categories.value.find((c) => c.code === code && c.is_active)?.id ?? "";
}
