// 採購單：預計建卡提示與「要建卡的品項不可選只登錄到貨」的送出前檢查（讀資料用服務端；寫入仍走資料庫函式）。
import { adminClient } from "../server";
import { grossUnitPriceBase, thresholdsFromSettings, PROPERTY_SETTING_KEYS, type PropertyThresholds } from "./property-rules";
import { directAssetNotCardMessage, grossBaseFromInput, noStockBlockMessage, previewCardForItem, type CardCategory, type CardPreview } from "./po-card-rules";
import { GaError, must } from "./server";

export async function loadCardSettings(): Promise<{ thresholds: PropertyThresholds; taxRate: number }> {
  const rows = (await must((adminClient() as any).from("ga_workflow_settings").select("key,value_num").in("key", [...Object.values(PROPERTY_SETTING_KEYS), "po_tax_rate"]))) as any[];
  const tax = (rows || []).find((r) => r.key === "po_tax_rate");
  const rate = tax && tax.value_num !== null ? Number(tax.value_num) : 0.05;
  return { thresholds: thresholdsFromSettings(rows), taxRate: Number.isFinite(rate) ? rate : 0.05 };
}

export type PartInfo = { id: string; name: string; base_unit: string; purchase_unit: string | null; purchase_to_base_rate: number | null; category: CardCategory | null };

/** 料件 → 單位資訊與品類判斷資訊。 */
export async function loadPartInfos(partIds: string[]): Promise<Map<string, PartInfo>> {
  const out = new Map<string, PartInfo>();
  const ids = Array.from(new Set(partIds.filter(Boolean)));
  if (!ids.length) return out;
  const admin: any = adminClient();
  const parts = (await must(admin.from("ga_parts").select("id,name,base_unit,purchase_unit,purchase_to_base_rate,item_category_id").in("id", ids))) as any[];
  const catIds = Array.from(new Set((parts || []).map((p) => p.item_category_id).filter(Boolean)));
  const cats = catIds.length
    ? ((await must(admin.from("ga_item_categories").select("id,mgmt_code,name,is_info_storage,default_asset_class_code,default_useful_life_years").in("id", catIds))) as any[])
    : [];
  const byCat = new Map((cats || []).map((c) => [c.id, c]));
  for (const p of parts || []) {
    const c = byCat.get(p.item_category_id) as any;
    out.set(p.id, {
      id: p.id, name: p.name, base_unit: p.base_unit, purchase_unit: p.purchase_unit, purchase_to_base_rate: p.purchase_to_base_rate === null ? null : Number(p.purchase_to_base_rate),
      category: c ? { mgmt_code: c.mgmt_code, name: c.name, is_info_storage: !!c.is_info_storage, default_asset_class_code: c.default_asset_class_code, default_useful_life_years: c.default_useful_life_years === null ? null : Number(c.default_useful_life_years) } : null,
    });
  }
  return out;
}

/** 已存在的採購單：每個品項的預計建卡結果（key = 品項 id），以及品項料件的單位與品類資訊（key = 料件 id，編輯畫面即時重算用）。 */
export async function cardDataForPo(poId: string): Promise<{ preview: Record<string, CardPreview>; parts: Record<string, PartInfo> }> {
  const admin: any = adminClient();
  const items = (await must(admin.from("ga_purchase_order_items").select("id,part_id,quantity,quantity_base,unit_price,unit_price_gross").eq("po_id", poId))) as any[];
  const [{ thresholds, taxRate }, parts] = await Promise.all([loadCardSettings(), loadPartInfos((items || []).map((i) => i.part_id))]);
  const out: Record<string, CardPreview> = {};
  const partsOut: Record<string, PartInfo> = {};
  parts.forEach((v, k) => { partsOut[k] = v; });
  for (const i of items || []) {
    const part = i.part_id ? parts.get(i.part_id) : null;
    const gross = i.unit_price_gross !== null && i.unit_price_gross !== undefined ? Number(i.unit_price_gross) : Number(i.unit_price) * (1 + taxRate);
    out[i.id] = previewCardForItem(part?.category ?? null, grossUnitPriceBase(gross, Number(i.quantity), Number(i.quantity_base)), thresholds);
  }
  return { preview: out, parts: partsOut };
}

export async function previewStoredItems(poId: string): Promise<Record<string, CardPreview>> {
  return (await cardDataForPo(poId)).preview;
}

/** 已存在的採購單送核准／下訂前檢查：有要建卡的品項選了「只登錄到貨」就擋下；選「到貨直送門市」的品項若不是卡品項也擋下（422，白話）。 */
export async function assertStoredItemsCardable(poId: string) {
  const admin: any = adminClient();
  const items = (await must(admin.from("ga_purchase_order_items").select("id,line_no,item_name,part_id,fulfil_mode,quantity,quantity_base,unit_price,unit_price_gross").eq("po_id", poId).in("fulfil_mode", ["NO_STOCK", "DIRECT_ASSET"]))) as any[];
  if (!items?.length) return;
  const [{ thresholds, taxRate }, parts] = await Promise.all([loadCardSettings(), loadPartInfos(items.map((i) => i.part_id))]);
  for (const i of items) {
    const part = i.part_id ? parts.get(i.part_id) : null;
    const gross = i.unit_price_gross !== null && i.unit_price_gross !== undefined ? Number(i.unit_price_gross) : Number(i.unit_price) * (1 + taxRate);
    const qb = Number(i.quantity_base) > 0 ? Number(i.quantity_base) : Number(i.quantity);
    const base = grossUnitPriceBase(gross, Number(i.quantity), qb);
    if (i.fulfil_mode === "NO_STOCK") {
      if (!i.part_id) continue;
      const msg = noStockBlockMessage(i.line_no, i.item_name, i.fulfil_mode, previewCardForItem(part?.category ?? null, base, thresholds));
      if (msg) throw new GaError(422, msg, { code: "NO_STOCK_NEEDS_CARD" });
    } else {
      const msg = directAssetNotCardMessage(i.line_no, i.item_name, i.fulfil_mode, previewCardForItem(part?.category ?? null, base, thresholds));
      if (msg) throw new GaError(422, msg, { code: "DIRECT_NOT_CARD" });
    }
  }
}

/** 新增或修改草稿時（品項內容在請求裡）的檢查。items 為已通過格式驗證的品項內容。
 *  只登錄到貨（NO_STOCK）擋「要建卡」；到貨直送門市（DIRECT_ASSET）擋「不是卡品項」（品號沒品類也算）。 */
export async function assertPayloadItemsCardable(items: Array<Record<string, any>>, priceMode: "EXCL" | "INCL") {
  const candidates = items.map((it, idx) => ({ it, idx })).filter(({ it }) => (it.fulfil_mode === "NO_STOCK" || it.fulfil_mode === "DIRECT_ASSET") && it.part_id);
  if (!candidates.length) return;
  const [{ thresholds, taxRate }, parts] = await Promise.all([loadCardSettings(), loadPartInfos(candidates.map(({ it }) => it.part_id))]);
  for (const { it, idx } of candidates) {
    const part = parts.get(it.part_id);
    if (!part) continue;
    const unit = typeof it.unit === "string" && it.unit.trim() ? it.unit.trim() : part.base_unit;
    const price = Number(it.unit_price ?? 0) || 0;
    const gross = grossBaseFromInput(price, priceMode, taxRate, unit !== part.base_unit, part.purchase_to_base_rate);
    const preview = previewCardForItem(part.category, gross, thresholds);
    const label = String(it.item_name || part.name || "");
    if (it.fulfil_mode === "DIRECT_ASSET") {
      const dmsg = directAssetNotCardMessage(idx + 1, label, "DIRECT_ASSET", preview);
      if (dmsg) throw new GaError(422, dmsg, { code: "DIRECT_NOT_CARD" });
      continue;
    }
    const msg = noStockBlockMessage(idx + 1, label, "NO_STOCK", preview);
    if (msg) throw new GaError(422, msg, { code: "NO_STOCK_NEEDS_CARD" });
  }
}
