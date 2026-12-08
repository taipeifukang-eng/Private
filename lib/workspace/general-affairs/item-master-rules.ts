// 商品主檔：管理分類、品類、品號格式（規格第 0、1 節）。純函式，無相依；與資料庫 ga_part_code_is_new / ga_next_part_code 的組字規則一致。

export type LabelSpec = "BIG" | "SMALL" | "NONE";
export const LABEL_SPECS: readonly LabelSpec[] = ["BIG", "SMALL", "NONE"];
export const LABEL_SPEC_LABELS: Record<LabelSpec, string> = {
  BIG: "大標籤（40×100mm）",
  SMALL: "小標籤（約 25×15mm，只印 QR 與設備卡號）",
  NONE: "不貼標（貼在存放處）",
};

/** 管理分類（固定 7 筆，07 設施為第二批新增，總務可改名稱，不可改碼）。名稱只是預設值，實際名稱以資料庫 ga_item_mgmt_categories 為準。 */
export const MGMT_CATEGORIES: ReadonlyArray<{ code: string; name: string }> = [
  { code: "01", name: "列管設備" }, { code: "02", name: "耐用器具" }, { code: "03", name: "一般用品" },
  { code: "04", name: "配件材料" }, { code: "05", name: "活動物資" }, { code: "06", name: "權限與印信" }, { code: "07", name: "設施" },
];
/** 每一件都建設備卡的管理分類。 */
export const ALWAYS_CARD_MGMT_CODES: readonly string[] = ["01", "02", "06", "07"];
/** 設施（管理分類 07）：設備卡的設備轉移單目的地只能是門市（D10）。 */
export const FACILITY_MGMT_CODE = "07";
/** 達門檻或資訊儲存才建設備卡的管理分類（其餘做數量管理）。 */
export const THRESHOLD_CARD_MGMT_CODES: readonly string[] = ["03", "04", "05"];

export const ITEM_CATEGORY_CODE_PATTERN = /^[A-Z]{4}$/;
export const PART_CODE_PATTERN = /^[0-9]{2}[A-Z]{4}[0-9]{3}$/;

export function isItemCategoryCode(value: unknown): value is string {
  return typeof value === "string" && ITEM_CATEGORY_CODE_PATTERN.test(value);
}

/** 品號是否為新格式（管理分類 2 碼 + 品類英文 4 碼 + 規格流水 3 碼，例 01MONI001）。 */
export function isNewPartCode(value: string | null | undefined): boolean {
  return PART_CODE_PATTERN.test(String(value ?? ""));
}

/** 組品號。流水 1 到 999。 */
export function formatPartCode(mgmtCode: string, categoryCode: string, serial: number): string {
  if (!/^[0-9]{2}$/.test(mgmtCode)) throw new Error("管理分類碼必須是 2 位數字");
  if (!isItemCategoryCode(categoryCode)) throw new Error("品類英文碼必須是 4 個大寫英文字母");
  if (!Number.isInteger(serial) || serial < 1 || serial > 999) throw new Error("品號流水必須是 1 到 999");
  return `${mgmtCode}${categoryCode}${String(serial).padStart(3, "0")}`;
}

export type ParsedPartCode = { mgmtCode: string; categoryCode: string; serial: number };

export function parsePartCode(value: string | null | undefined): ParsedPartCode | null {
  const text = String(value ?? "").trim().toUpperCase();
  if (!PART_CODE_PATTERN.test(text)) return null;
  return { mgmtCode: text.slice(0, 2), categoryCode: text.slice(2, 6), serial: Number(text.slice(6, 9)) };
}

/** 總務整併 A3：新增料件必須選品類，品號一律由系統依品類產生。回傳錯誤訊息；沒有問題回傳 null。 */
export const PART_CREATE_NEEDS_CATEGORY_MESSAGE = "新增料件必須選品類，品號由系統依品類自動產生";
export const PART_CREATE_NO_MANUAL_CODE_MESSAGE = "品號由系統依品類自動產生，不能手動輸入";
export function partCreateCategoryError(input: { item_category_id?: unknown; part_code?: unknown }): string | null {
  const cat = String(input.item_category_id ?? "").trim();
  if (!cat) return PART_CREATE_NEEDS_CATEGORY_MESSAGE;
  if (String(input.part_code ?? "").trim()) return PART_CREATE_NO_MANUAL_CODE_MESSAGE;
  return null;
}

// ---- 第二批（總務整併）：品類必填旗標、品號預設保固月數、貼標說明
/** 品類的 4 個必填旗標（建卡、期初建檔、品號儲存時依品類檢查）。 */
export const CATEGORY_REQUIRE_FLAGS = [
  { key: "requires_brand", label: "品牌必填" },
  { key: "requires_model", label: "型號必填" },
  { key: "requires_serial_number", label: "序號必填" },
  { key: "requires_warranty", label: "保固必填" },
] as const;
export type CategoryRequireFlag = (typeof CATEGORY_REQUIRE_FLAGS)[number]["key"];

/** 預設保固月數上限（與資料庫 0～120 一致）。 */
export const WARRANTY_MONTHS_MAX = 120;
export const WARRANTY_REQUIRED_MESSAGE = "這個品類要求填寫保固月數，請先填「預設保固月數」";

/** 整理保固月數：空白回 null；必須是 0 到 120 的整數，否則丟白話錯誤。 */
export function normalizeWarrantyMonths(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isInteger(n) || n < 0 || n > WARRANTY_MONTHS_MAX) throw new Error(`預設保固月數請填 0 到 ${WARRANTY_MONTHS_MAX} 的整數`);
  return n;
}

/** 品類勾「保固必填」時，品號必須有保固月數（0 也算有填）。沒有問題回 null。 */
export function partWarrantyError(requiresWarranty: boolean | null | undefined, months: number | null | undefined): string | null {
  return requiresWarranty && (months === null || months === undefined) ? WARRANTY_REQUIRED_MESSAGE : null;
}

/** 把資料庫（觸發器）的保固必填錯誤轉成白話；不是這類錯誤回 null。 */
export function warrantyDbMessage(message: string | null | undefined): string | null {
  return /WARRANTY_REQUIRED/.test(String(message ?? "")) ? WARRANTY_REQUIRED_MESSAGE : null;
}

/** 設施（管理分類 07）設備轉移單目的地只能是門市時的白話訊息（G2 轉移視窗與 DB 錯誤碼 FACILITY_STORE_ONLY 共用）。 */
export const FACILITY_STORE_ONLY_MESSAGE = "設施只能轉到門市";

// ---- 第一期第一批 B 組：DPOS 貨號（品號主檔選填欄位；不限制唯一，重複時只提示、仍可存；一個品號只有一格）
/** DPOS 貨號長度上限（與資料庫 ga_parts_dpos_code_check 一致）。 */
export const DPOS_CODE_MAX = 60;
export const DPOS_CODE_TOO_LONG_MESSAGE = `DPOS 貨號最多 ${DPOS_CODE_MAX} 個字`;

/** 整理 DPOS 貨號：去前後空白，空白視為沒填（回 null，資料庫存 NULL）；超過 60 字丟白話錯誤。 */
export function normalizeDposCode(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (Array.from(text).length > DPOS_CODE_MAX) throw new Error(DPOS_CODE_TOO_LONG_MESSAGE);
  return text;
}

/** 與資料庫比對 DPOS 貨號重複時一致：去空白、不分大小寫。 */
export function dposKey(value: unknown): string {
  return String(value ?? "").trim().toUpperCase();
}

export type DposDuplicate = { id: string; part_code: string | null; name: string };

/** 重複提示文字：已有哪些品號用了同一個貨號。沒有重複回 null。 */
export function dposDuplicateMessage(dups: ReadonlyArray<Pick<DposDuplicate, "part_code" | "name">> | null | undefined): string | null {
  if (!dups || !dups.length) return null;
  const list = dups.slice(0, 3).map((d) => `${d.part_code || "（未編品號）"} ${d.name}`).join("、");
  return `已有 ${dups.length} 個品號用了這個 DPOS 貨號（${list}${dups.length > 3 ? " 等" : ""}），仍可儲存；日後 DPOS 對帳時同一個貨號會對到多個品號。`;
}
