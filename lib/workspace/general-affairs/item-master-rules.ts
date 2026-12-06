// 商品主檔：管理分類、品類、品號格式（規格第 0、1 節）。純函式，無相依；與資料庫 ga_part_code_is_new / ga_next_part_code 的組字規則一致。

export type LabelSpec = "BIG" | "SMALL" | "NONE";
export const LABEL_SPECS: readonly LabelSpec[] = ["BIG", "SMALL", "NONE"];
export const LABEL_SPEC_LABELS: Record<LabelSpec, string> = {
  BIG: "大標籤（40×100mm）",
  SMALL: "小標籤（約 25×15mm，只印 QR 與設備卡號）",
  NONE: "不貼標（貼在存放處）",
};

/** 管理分類（固定 6 筆，總務可改名稱，不可改碼）。名稱只是預設值，實際名稱以資料庫 ga_item_mgmt_categories 為準。 */
export const MGMT_CATEGORIES: ReadonlyArray<{ code: string; name: string }> = [
  { code: "01", name: "列管設備" }, { code: "02", name: "耐用器具" }, { code: "03", name: "一般用品" },
  { code: "04", name: "配件材料" }, { code: "05", name: "活動物資" }, { code: "06", name: "權限與印信" },
];
/** 每一件都建設備卡的管理分類。 */
export const ALWAYS_CARD_MGMT_CODES: readonly string[] = ["01", "02", "06"];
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
