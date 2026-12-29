// 分頁內各對話框回報「有未儲存內容／送出中」給頁籤。
import type { InjectionKey } from "vue";
export const PG_DIRTY: InjectionKey<(key: symbol, dirty: boolean) => void> = Symbol("pg-dirty");
export const PG_BUSY: InjectionKey<(key: symbol, busy: boolean) => void> = Symbol("pg-busy");
