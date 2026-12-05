// 採購品項「預計建卡與財產判斷」（規格第 1、2 節）：純函式，採購單畫面提示與送出前檢查共用。
// 判斷金額 = 該採購品項換算成每一基本單位的含稅單價（不含運費、不含調整分攤）。
import { judgeProperty, needsEquipmentCard, DEFAULT_PROPERTY_THRESHOLDS, PROPERTY_TYPE_LABELS, assetClassRequired, type PropertyThresholds, type PropertyType } from "./property-rules";

/** 料件所屬品類的判斷所需資訊（沒有指定品類的舊料件為 null，無法判斷）。 */
export type CardCategory = {
  mgmt_code: string;
  name: string;
  is_info_storage: boolean;
  default_asset_class_code: string | null;
  default_useful_life_years: number | null;
};

export type CardPreview = {
  /** 無法判斷（自由品名，或料件還沒有指定品類）。 */
  known: boolean;
  needs_card: boolean;
  property_type: PropertyType;
  property_label: string;
  /** 需要財產編號卻沒有資產分類碼（建卡時會報 ASSET_CLASS_REQUIRED）。 */
  asset_class_missing: boolean;
  category_name: string | null;
  gross_unit_price_base: number | null;
  text: string;
};

const money = (n: number) => `NT$ ${Math.round(n).toLocaleString("en-US")}`;

/** 單一品項的預計結果。priceGrossBase 為每基本單位含稅單價；category 為 null 表示無法判斷。 */
export function previewCardForItem(category: CardCategory | null, priceGrossBase: number | null, t: PropertyThresholds = DEFAULT_PROPERTY_THRESHOLDS): CardPreview {
  if (!category) {
    return { known: false, needs_card: false, property_type: "NONE", property_label: "無法判斷", asset_class_missing: false, category_name: null, gross_unit_price_base: priceGrossBase, text: "這個料件還沒有指定品類，無法預計是否建卡與財產類別（請先到料件指定品類）" };
  }
  const price = priceGrossBase ?? 0;
  const needsCard = needsEquipmentCard(category.mgmt_code, price, category.is_info_storage, t);
  const type = judgeProperty({ priceGross: price, usefulLifeYears: category.default_useful_life_years, isInfoStorage: category.is_info_storage }, t);
  // 不需建卡的數量管理品項不會產生設備，因此也不編財產編號。
  const property: PropertyType = needsCard ? type : "NONE";
  const missing = needsCard && assetClassRequired(property, category.default_asset_class_code);
  const text = !needsCard
    ? `預計：只做數量管理，不建設備卡（含稅單價 ${money(price)}，未達 ${money(t.controlThreshold)}）`
    : `預計：每件建設備卡，${property === "NONE" ? "不編財產編號" : `財產類別「${PROPERTY_TYPE_LABELS[property]}」`}（含稅單價 ${money(price)}）${missing ? "；但品類沒有預設資產分類碼，到貨建卡時會被擋下" : ""}`;
  return { known: true, needs_card: needsCard, property_type: property, property_label: needsCard ? PROPERTY_TYPE_LABELS[property] : "不建卡", asset_class_missing: missing, category_name: category.name, gross_unit_price_base: price, text };
}

/** 規格第 1 節：要求建卡的品項不可選「只登錄到貨」（NO_STOCK，不入庫也不建設備）。回傳白話訊息；可以就回 null。 */
export function noStockBlockMessage(lineNo: number, itemName: string, fulfilMode: string, preview: CardPreview): string | null {
  if (fulfilMode !== "NO_STOCK" || !preview.known || !preview.needs_card) return null;
  return `第 ${lineNo} 項「${itemName}」需要建設備卡（${preview.text.replace(/^預計：/, "")}），不能選「只登錄到貨」，請改成「入總部庫存」或「到貨直接建設備」`;
}

/**
 * 「到貨直接建設備」的品項沒有料件、或料件還沒指定品類時，建卡拿不到預設資產分類碼：
 * 含稅單價達列管門檻（會被判列管或列帳、需要財產編號）就一定會在到貨當下被擋（ASSET_CLASS_REQUIRED），所以送核准、下訂前先擋。
 * 有品類的品項不在這裡處理（缺預設分類碼由預計提示顯示）。回傳白話訊息；可以就回 null。
 */
export function directAssetNeedsCategoryMessage(lineNo: number, itemName: string, fulfilMode: string, hasPart: boolean, category: CardCategory | null, priceGrossBase: number | null, t: PropertyThresholds = DEFAULT_PROPERTY_THRESHOLDS): string | null {
  if (fulfilMode !== "DIRECT_ASSET" || category) return null;
  const type = judgeProperty({ priceGross: priceGrossBase ?? 0, usefulLifeYears: null, isInfoStorage: false }, t);
  if (type === "NONE") return null;
  return hasPart
    ? `第 ${lineNo} 項「${itemName}」含稅單價 ${money(priceGrossBase ?? 0)} 已達列管門檻，到貨要建設備卡並編財產編號，但這個料件還沒有指定品類（拿不到資產分類碼）。請先到料件指定品類，或改選已指定品類的料件`
    : `第 ${lineNo} 項「${itemName}」含稅單價 ${money(priceGrossBase ?? 0)} 已達列管門檻，到貨要建設備卡並編財產編號，但自由品名的品項沒有品類（拿不到資產分類碼）。請第 ${lineNo} 項改選已指定品類的料件`;
}

/** 輸入單價 → 每基本單位含稅單價。priceMode INCL：輸入就是含稅單價；EXCL：未稅單價 x (1 + 稅率)。單位若為採購單位，除以換算率。 */
export function grossBaseFromInput(unitPrice: number, priceMode: "EXCL" | "INCL", taxRate: number, unitIsPurchase: boolean, purchaseToBaseRate: number | null): number {
  const gross = priceMode === "INCL" ? unitPrice : unitPrice * (1 + taxRate);
  const rate = unitIsPurchase && purchaseToBaseRate && purchaseToBaseRate > 0 ? purchaseToBaseRate : 1;
  return gross / rate;
}
