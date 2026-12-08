// 設備與財產「購入／取得金額」遮罩（總務第一期 A 組，規格 2.1、補丁 119）：純函式，伺服端、舊版 API 與單元測試共用，無相依。
// 規則：沒有 general_affairs.asset_cost.view 的人，金額欄位由伺服器直接不送出（連鍵都沒有）；畫面看不到欄位就不顯示欄位與表頭，不是顯示 ＊＊＊。
// 店長、督導與店長同一規則：只給白名單欄位，不能看金額；要給某人看，在角色權限頁勾「看設備與財產購入／取得金額」。

/** 資料庫 ga_equipment 的三個金額欄（資料庫端同樣對 authenticated／anon 鎖欄位讀取，見 20261208100000_ga_p1a_cost_mask.sql）。 */
export const ASSET_COST_COLUMNS = ["purchase_amount", "acquisition_amount_gross", "acquisition_amount_net"] as const;

/** 財產目錄列（CatalogRow）上的金額鍵。 */
export const CATALOG_COST_KEYS = ["grossAmount", "netAmount"] as const;

/** 財產目錄匯出的金額欄表頭（含稅、未稅）。 */
export const CATALOG_COST_HEADERS = ["含稅金額", "未稅金額"] as const;

/** 需求單選卡出庫清單裡每張卡的單價鍵（price_gross）、採購出庫單裡每張卡的購入金額鍵（purchase_amount）。 */
export const ISSUE_CARD_COST_KEYS = ["price_gross"] as const;
export const DISPATCH_CARD_COST_KEYS = ["purchase_amount"] as const;

/**
 * 每個會輸出設備／財產金額的出口，以及它沒有金額權限時「不可以出現」的鍵。
 * 單元測試逐一覆蓋；新增任何輸出金額的出口，必須先加到這張表，並補上遮罩。
 */
export const COST_SURFACES = [
  { id: "ga-equipment-list", where: "新版設備清冊（GET /api/workspace/general-affairs/equipment）", keys: ASSET_COST_COLUMNS },
  { id: "ga-equipment-detail", where: "新版設備詳情／編輯回傳（GET、PATCH …/equipment/:id）", keys: ASSET_COST_COLUMNS },
  { id: "ga-property-catalog", where: "財產目錄列表（GET …/property/catalog）", keys: CATALOG_COST_KEYS },
  { id: "ga-property-export", where: "財產目錄匯出（GET …/property/catalog/export 與前端 Excel 欄位）", keys: CATALOG_COST_KEYS },
  { id: "ga-property-item", where: "財產單件詳情（GET …/property/items/:id）", keys: CATALOG_COST_KEYS },
  { id: "ga-property-confirm", where: "建檔確認清單（GET …/property/confirm）", keys: CATALOG_COST_KEYS },
  { id: "ga-req-issuable-cards", where: "需求單選卡出庫（ga_ws_req_issuable_cards 的 cards[].price_gross）", keys: ISSUE_CARD_COST_KEYS },
  { id: "ga-po-dispatch-data", where: "採購出庫單明細（ga_po_dispatch_data 的 equipment[].purchase_amount）", keys: DISPATCH_CARD_COST_KEYS },
  { id: "legacy-equipment-list", where: "舊版設備清單（GET /api/general-affairs/equipment）", keys: ASSET_COST_COLUMNS },
  { id: "legacy-equipment-detail", where: "舊版設備單筆（GET、PATCH /api/general-affairs/equipment/:id）", keys: ASSET_COST_COLUMNS },
] as const;

/** 傳進來的物件（淺層）拿掉指定的金額鍵；回傳新物件，不改原物件。 */
export function omitKeys<T extends Record<string, any>>(row: T, keys: readonly string[]): T {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row || {})) if (!keys.includes(k)) out[k] = v;
  return out as T;
}

/** 設備卡資料列拿掉三個金額欄。 */
export function stripAssetCost<T extends Record<string, any>>(row: T): T {
  return omitKeys(row, ASSET_COST_COLUMNS);
}

/** 只有有權限時保留金額，否則拿掉。 */
export function maskAssetCost<T extends Record<string, any>>(row: T, canSeeCost: boolean): T {
  return canSeeCost ? row : stripAssetCost(row);
}

/** 財產目錄列拿掉金額鍵。 */
export function maskCatalogCost<T extends Record<string, any>>(row: T, canSeeCost: boolean): T {
  return canSeeCost ? row : omitKeys(row, CATALOG_COST_KEYS);
}

/** 寫入資料（PATCH 等）：沒有金額權限的人送來的金額欄一律丟掉（不改金額、也不報錯，畫面本來就沒有這個輸入框）。 */
export function dropCostFromPatch<T extends Record<string, any>>(patch: T, canSeeCost: boolean): T {
  return canSeeCost ? patch : stripAssetCost(patch);
}

/** 物件是否還含有任何金額鍵（測試與防呆用）。 */
export function hasCostKey(row: Record<string, any> | null | undefined, keys: readonly string[] = [...ASSET_COST_COLUMNS, ...CATALOG_COST_KEYS]): boolean {
  if (!row || typeof row !== "object") return false;
  return keys.some((k) => Object.prototype.hasOwnProperty.call(row, k));
}

/** 巢狀檢查：陣列或物件內任何一層出現金額鍵就回 true（API 回應整包檢查用）。 */
export function deepHasCostKey(value: unknown, keys: readonly string[] = [...ASSET_COST_COLUMNS, ...CATALOG_COST_KEYS, ...ISSUE_CARD_COST_KEYS]): boolean {
  if (Array.isArray(value)) return value.some((v) => deepHasCostKey(v, keys));
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (keys.includes(k)) return true;
      if (deepHasCostKey(v, keys)) return true;
    }
  }
  return false;
}

/** 資料庫金額取值函式 ga_ws_equipment_cost 回來的列，依設備 id 合併進資料列（沒有金額列就維持原樣，不補鍵）。 */
export function mergeCostRows<T extends { id: string } & Record<string, any>>(rows: T[], costs: Array<{ id: string } & Record<string, any>> | null | undefined): T[] {
  const byId = new Map((costs || []).map((c) => [c.id, c]));
  for (const r of rows) {
    const c = byId.get(r.id);
    if (!c) continue;
    for (const k of ASSET_COST_COLUMNS) if (k in c) (r as Record<string, any>)[k] = c[k];
  }
  return rows;
}
