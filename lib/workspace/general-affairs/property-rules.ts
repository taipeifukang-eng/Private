// 財產編號與列帳／列管判斷（規格第 0、2 節）：純函式，無相依；與資料庫函式
// ga_property_judge / ga_item_needs_card / ga_property_no_format 等價（tests/unit/GAIM 以同一組邊界值驗證）。

export const PROPERTY_COMPANY_CODE = "FKR";
export type PropertyType = "LEDGER" | "CONTROL" | "NONE";
export const PROPERTY_TYPES: readonly PropertyType[] = ["LEDGER", "CONTROL", "NONE"];
export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = { LEDGER: "列帳", CONTROL: "列管", NONE: "不編財產編號" };
/** 財產編號第 4 碼：列帳 1、列管 8。 */
export const PROPERTY_TYPE_DIGIT: Record<Exclude<PropertyType, "NONE">, string> = { LEDGER: "1", CONTROL: "8" };

export type PropertyThresholds = { ledgerThreshold: number; controlThreshold: number; ledgerMinLifeYears: number };
/** 預設門檻（資料庫 ga_workflow_settings 的 property_ledger_threshold／property_control_threshold／property_ledger_min_life_years）。 */
export const DEFAULT_PROPERTY_THRESHOLDS: PropertyThresholds = { ledgerThreshold: 80000, controlThreshold: 20000, ledgerMinLifeYears: 2 };
export const PROPERTY_SETTING_KEYS = {
  ledgerThreshold: "property_ledger_threshold",
  controlThreshold: "property_control_threshold",
  ledgerMinLifeYears: "property_ledger_min_life_years",
} as const;

/** 由 ga_workflow_settings 的 key/value_num 列組出門檻；缺值用預設。 */
export function thresholdsFromSettings(rows: Array<{ key: string; value_num: number | string | null }> | null | undefined): PropertyThresholds {
  const get = (key: string, fallback: number) => {
    const row = (rows || []).find((r) => r.key === key);
    const n = row && row.value_num !== null && row.value_num !== undefined ? Number(row.value_num) : NaN;
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    ledgerThreshold: get(PROPERTY_SETTING_KEYS.ledgerThreshold, DEFAULT_PROPERTY_THRESHOLDS.ledgerThreshold),
    controlThreshold: get(PROPERTY_SETTING_KEYS.controlThreshold, DEFAULT_PROPERTY_THRESHOLDS.controlThreshold),
    ledgerMinLifeYears: get(PROPERTY_SETTING_KEYS.ledgerMinLifeYears, DEFAULT_PROPERTY_THRESHOLDS.ledgerMinLifeYears),
  };
}

export type JudgeInput = {
  /** 該批含稅單價（每一基本單位）；期初建檔用填寫的含稅取得金額。空值視為 0。 */
  priceGross: number | null | undefined;
  /** 耐用年數；空值視為 0（未滿最低年數）。 */
  usefulLifeYears: number | null | undefined;
  /** 品類是否為資訊儲存設備。 */
  isInfoStorage?: boolean;
};

/**
 * 列帳／列管判斷：
 * - 含稅單價 >= 列帳門檻 且 耐用年數 >= 最低年數 → LEDGER
 * - 含稅單價 >= 列管門檻（含「>= 列帳門檻但耐用不足」）→ CONTROL
 * - 資訊儲存設備不論金額至少 CONTROL
 * - 其餘 NONE
 */
export function judgeProperty(input: JudgeInput, t: PropertyThresholds = DEFAULT_PROPERTY_THRESHOLDS): PropertyType {
  const price = Number(input.priceGross ?? 0) || 0;
  const life = Number(input.usefulLifeYears ?? 0) || 0;
  if (price >= t.ledgerThreshold && life >= t.ledgerMinLifeYears) return "LEDGER";
  if (price >= t.controlThreshold || price >= t.ledgerThreshold) return "CONTROL";
  if (input.isInfoStorage) return "CONTROL";
  return "NONE";
}

/** 管理分類 01、02、06、07（設施）每件建卡；03、04、05 含稅單價達列管門檻或品類為資訊儲存設備才建卡。 */
export function needsEquipmentCard(
  mgmtCode: string,
  priceGross: number | null | undefined,
  isInfoStorage = false,
  t: PropertyThresholds = DEFAULT_PROPERTY_THRESHOLDS,
): boolean {
  if (mgmtCode === "01" || mgmtCode === "02" || mgmtCode === "06" || mgmtCode === "07") return true;
  if (mgmtCode === "03" || mgmtCode === "04" || mgmtCode === "05") return !!isInfoStorage || (Number(priceGross ?? 0) || 0) >= t.controlThreshold;
  return false;
}

/** 採購品項換算：每採購單位含稅單價 x 採購數量 / 基本單位數量 = 每基本單位含稅單價（不含運費、不含 adjustments 分攤）。 */
export function grossUnitPriceBase(unitPriceGross: number, quantity: number, quantityBase: number): number {
  if (!(quantityBase > 0)) return 0;
  return (unitPriceGross * quantity) / quantityBase;
}

export class PropertyNoError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/** 組財產編號：FKR + 列帳 1／列管 8 + 資產分類碼 2 碼 + 流水 5 碼 [+ 子編碼 3 碼]。同批只有 1 件時 sub 傳 null（11 碼）。 */
export function formatPropertyNo(type: Exclude<PropertyType, "NONE">, assetClassCode: string, serial: number, sub?: number | null): string {
  if (type !== "LEDGER" && type !== "CONTROL") throw new PropertyNoError("TYPE", "財產類別只能是列帳或列管");
  if (!/^[0-9]{2}$/.test(assetClassCode)) throw new PropertyNoError("CLASS", "資產分類碼必須是 2 位數字");
  if (!Number.isInteger(serial) || serial < 1 || serial > 99999) throw new PropertyNoError("SERIAL", "財產流水碼必須是 1 到 99999");
  if (sub !== null && sub !== undefined && (!Number.isInteger(sub) || sub < 1 || sub > 999)) throw new PropertyNoError("SUB", "子編碼必須是 1 到 999");
  return `${PROPERTY_COMPANY_CODE}${PROPERTY_TYPE_DIGIT[type]}${assetClassCode}${String(serial).padStart(5, "0")}${sub ? String(sub).padStart(3, "0") : ""}`;
}

export const PROPERTY_NO_PATTERN = /^FKR[18][0-9]{2}[0-9]{5}([0-9]{3})?$/;

export type ParsedPropertyNo = { type: Exclude<PropertyType, "NONE">; assetClassCode: string; serial: number; sub: number | null };

/** 解析財產編號；格式不符回 null。 */
export function parsePropertyNo(value: string | null | undefined): ParsedPropertyNo | null {
  const text = String(value ?? "").trim().toUpperCase();
  if (!PROPERTY_NO_PATTERN.test(text)) return null;
  return {
    type: text[3] === "1" ? "LEDGER" : "CONTROL",
    assetClassCode: text.slice(4, 6),
    serial: Number(text.slice(6, 11)),
    sub: text.length === 14 ? Number(text.slice(11, 14)) : null,
  };
}

/** 資產分類碼（附件一）。 */
export const ASSET_CLASSES: ReadonlyArray<{ code: string; name: string }> = [
  { code: "11", name: "土地" }, { code: "21", name: "房屋及建物" }, { code: "31", name: "機器設備" }, { code: "41", name: "運輸設備" },
  { code: "51", name: "生財器具" }, { code: "61", name: "辦公設備" }, { code: "71", name: "資訊設備" }, { code: "81", name: "租賃資產" }, { code: "91", name: "軟體及資訊系統" },
];

/** 需要財產編號（列帳／列管）卻沒有有效資產分類碼時回傳錯誤代碼 ASSET_CLASS_REQUIRED，與資料庫例外同名。 */
export function assetClassRequired(type: PropertyType, assetClassCode: string | null | undefined): boolean {
  return type !== "NONE" && !ASSET_CLASSES.some((c) => c.code === assetClassCode);
}
