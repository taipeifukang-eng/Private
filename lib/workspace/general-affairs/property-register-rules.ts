// 期初建檔、建檔確認、財產目錄的純規則（無相依，可單元測試）：目錄篩選參數、顯示欄位組合、Excel 匯出欄位、草稿修改欄位白名單、標籤規格分組。
import { PROPERTY_TYPE_LABELS, type PropertyType } from "./property-rules";
import { ONBOARDING_LABEL, ONBOARDING_STATUSES } from "./asset-fields";
import { CATALOG_COST_HEADERS } from "./asset-cost-rules";
import type { LabelSpec } from "./item-master-rules";
import type { OpeningMapped } from "./property-import-columns";

export const CATALOG_PAGE_SIZE = 50;
export const CATALOG_EXPORT_LIMIT = 5000;

export const EQUIPMENT_STATUS_LABELS: Record<string, string> = { ACTIVE: "使用中", TEMPORARILY_STOPPED: "暫停使用", SPARE: "備品", RETIRED: "退役", SCRAPPED: "已報廢", IN_STOCK: "庫存中" };
export const REGISTRATION_LABELS: Record<string, string> = { DRAFT: "草稿（待確認）", CONFIRMED: "已確認" };
export const HOLDER_LABELS: Record<string, string> = { STORE: "門市", DEPARTMENT: "總部單位", WAREHOUSE: "庫存位置（倉庫）" };

export type HolderKind = "STORE" | "DEPARTMENT" | "WAREHOUSE";

/** 目錄的「有財產編號」預設範圍。ALL=全部設備（含不編號）。 */
export type CatalogTypeFilter = "TAGGED" | "LEDGER" | "CONTROL" | "NONE" | "ALL";
export type CatalogFilters = {
  type: CatalogTypeFilter;
  assetClass: string;
  mgmtCode: string;
  itemCategoryId: string;
  storeId: string;
  departmentId: string;
  locationId: string;
  holder: "" | HolderKind;
  status: string;
  registration: "" | "DRAFT" | "CONFIRMED";
  /** 貼標狀態（onboarding_status）；空字串＝不篩。 */
  onboarding: "" | (typeof ONBOARDING_STATUSES)[number];
  q: string;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 從網址參數整理出目錄篩選；格式不對的值一律忽略（不報錯、不放進查詢）。 */
export function parseCatalogFilters(params: URLSearchParams, defaultType: CatalogTypeFilter = "TAGGED"): CatalogFilters {
  const get = (k: string) => (params.get(k) || "").trim();
  const uuid = (k: string) => (UUID.test(get(k)) ? get(k) : "");
  const type = get("type").toUpperCase();
  const holder = get("holder").toUpperCase();
  const reg = get("registration").toUpperCase();
  const status = get("status").toUpperCase();
  const onboarding = get("onboarding").toUpperCase();
  return {
    type: (["TAGGED", "LEDGER", "CONTROL", "NONE", "ALL"] as const).find((t) => t === type) ?? defaultType,
    assetClass: /^[0-9]{2}$/.test(get("assetClass")) ? get("assetClass") : "",
    mgmtCode: /^[0-9]{2}$/.test(get("mgmtCode")) ? get("mgmtCode") : "",
    itemCategoryId: uuid("itemCategoryId"),
    storeId: uuid("storeId"),
    departmentId: uuid("departmentId"),
    locationId: uuid("locationId"),
    holder: (["STORE", "DEPARTMENT", "WAREHOUSE"] as const).find((h) => h === holder) ?? "",
    status: status in EQUIPMENT_STATUS_LABELS ? status : "",
    registration: (["DRAFT", "CONFIRMED"] as const).find((r) => r === reg) ?? "",
    onboarding: ONBOARDING_STATUSES.find((o) => o === onboarding) ?? "",
    q: get("q").slice(0, 100),
  };
}

export type CatalogRow = {
  id: string;
  assetCode: string | null;
  propertyNo: string | null;
  propertyType: PropertyType;
  partCode: string | null;
  legacyPartCode: string | null;
  itemCategoryName: string | null;
  mgmtCode: string | null;
  name: string;
  spec: string | null;
  brand: string | null;
  model: string | null;
  serialNumber: string | null;
  acquiredAt: string | null;
  /** 含稅／未稅取得金額：沒有 general_affairs.asset_cost.view 的人，伺服器不送出這兩個鍵（所以是選填）。 */
  grossAmount?: number | null;
  netAmount?: number | null;
  usefulLifeYears: number | null;
  assetClassCode: string | null;
  assetClassName: string | null;
  holderKind: HolderKind;
  useUnit: string;
  custodian: string;
  location: string;
  /** 位置說明（座位、櫃位等，編輯用）。 */
  locationDetail: string | null;
  status: string;
  registrationStatus: "DRAFT" | "CONFIRMED";
  /** 貼標狀態代碼（待上傳照片、待複核、已完成…）；顯示用 onboardingStatusText。 */
  onboardingStatus: string | null;
  legacyPropertyNo: string | null;
  notes: string | null;
  updatedAt: string;
};

/** 規格型號：型號優先，再接規格文字（兩者都有就用空格接起來）。 */
export function specModelText(model: string | null | undefined, spec: string | null | undefined): string {
  return [model, spec].map((s) => (s || "").trim()).filter(Boolean).join(" ");
}
/** 廠牌序號：廠牌與序號。 */
export function brandSerialText(brand: string | null | undefined, serial: string | null | undefined): string {
  const b = (brand || "").trim();
  const s = (serial || "").trim();
  return [b, s ? `S/N ${s}` : ""].filter(Boolean).join(" ");
}
/** 使用單位：門市設備＝門市名稱；總部設備＝使用單位；倉庫設備＝（未配發）。 */
export function useUnitText(kind: HolderKind, storeName: string | null | undefined, departmentName: string | null | undefined): string {
  if (kind === "STORE") return (storeName || "").trim() || "（門市）";
  if (kind === "DEPARTMENT") return (departmentName || "").trim() || "（總部）";
  return "（未配發）";
}
/** 存放地點：庫存位置名稱，或使用單位＋位置說明。 */
export function placeText(kind: HolderKind, locationName: string | null | undefined, locationDetail: string | null | undefined, area?: string | null): string {
  if (kind === "WAREHOUSE") return [(locationName || "").trim(), (locationDetail || "").trim()].filter(Boolean).join(" ");
  return [(area || "").trim(), (locationDetail || "").trim()].filter(Boolean).join(" ");
}

export function propertyTypeText(type: string | null | undefined): string {
  return PROPERTY_TYPE_LABELS[(type as PropertyType) || "NONE"] ?? "—";
}
/** 貼標狀態白話（沿用貼標流程的中文名稱）；不認得的值原樣顯示，空值顯示「—」。 */
export function onboardingStatusText(status: string | null | undefined): string {
  if (!status) return "—";
  return (ONBOARDING_LABEL as Record<string, { equipment: string }>)[status]?.equipment ?? status;
}
export function moneyText(n: number | null | undefined): string {
  return n === null || n === undefined ? "" : String(n);
}

/** 財產目錄匯出欄位（規格第 5 節第 3 點）：含稅、未稅金額都列、顯示舊編號。 */
export const CATALOG_EXPORT_HEADERS = [
  "財產編號", "設備卡號", "品號", "名稱", "規格型號", "取得日期", "含稅金額", "未稅金額", "列帳/列管", "資產分類",
  "使用單位", "保管人", "存放地點", "廠牌序號", "使用狀態", "舊編號", "建檔狀態",
] as const;
/** 匯出欄位：沒有金額權限（canSeeCost = false）就不含「含稅金額」「未稅金額」兩欄。 */
export function catalogExportHeaders(canSeeCost: boolean): string[] {
  return CATALOG_EXPORT_HEADERS.filter((h) => canSeeCost || !(CATALOG_COST_HEADERS as readonly string[]).includes(h));
}
export function catalogExportRow(r: CatalogRow): Record<(typeof CATALOG_EXPORT_HEADERS)[number], string | number> {
  return {
    財產編號: r.propertyNo || "",
    設備卡號: r.assetCode || "",
    品號: r.partCode || "",
    名稱: r.name,
    規格型號: specModelText(r.model, r.spec),
    取得日期: r.acquiredAt || "",
    含稅金額: r.grossAmount ?? "",
    未稅金額: r.netAmount ?? "",
    "列帳/列管": propertyTypeText(r.propertyType),
    資產分類: r.assetClassCode ? `${r.assetClassCode} ${r.assetClassName || ""}`.trim() : "",
    使用單位: r.useUnit,
    保管人: r.custodian,
    存放地點: r.location,
    廠牌序號: brandSerialText(r.brand, r.serialNumber),
    使用狀態: EQUIPMENT_STATUS_LABELS[r.status] || r.status,
    舊編號: r.legacyPropertyNo || "",
    建檔狀態: REGISTRATION_LABELS[r.registrationStatus] || r.registrationStatus,
  };
}

/** 草稿修改允許的欄位（其餘一律忽略）。 */
export const REGISTER_PATCH_KEYS = [
  "name", "brand", "model", "serial_number", "spec", "purchased_at", "acquisition_amount_gross", "acquisition_amount_net", "useful_life_years",
  "asset_class_code", "legacy_property_no", "notes", "location_detail",
] as const;
const REGISTER_LABEL: Record<string, string> = { name: "名稱", brand: "廠牌", model: "型號", serial_number: "序號", spec: "規格", legacy_property_no: "舊財產編號", notes: "備註", location_detail: "位置說明" };
const REGISTER_MAX: Record<string, number> = { name: 200, brand: 100, model: 100, serial_number: 100, spec: 200, legacy_property_no: 60, notes: 1000, location_detail: 200 };

export type RegisterHolderInput = { kind: HolderKind; storeId?: string; departmentId?: string; custodianEmployeeId?: string; locationId?: string };

/** 整理草稿修改內容（白名單、長度、數字與日期格式、放置處）；錯誤時丟 Error（中文訊息）。回傳要交給資料庫函式的 patch。 */
export function buildRegisterPatch(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of REGISTER_PATCH_KEYS) {
    if (!(key in input)) continue;
    const raw = input[key];
    const text = raw === null || raw === undefined ? "" : String(raw).trim();
    const max = REGISTER_MAX[key];
    if (max && text.length > max) throw new Error(`「${REGISTER_LABEL[key] || key}」太長（最長 ${max} 字）`);
    if (key === "name" && !text) throw new Error("名稱不可空白");
    if (key === "purchased_at" && text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error("取得日期請用 YYYY-MM-DD");
    if (["acquisition_amount_gross", "acquisition_amount_net", "useful_life_years"].includes(key) && text) {
      const n = Number(text.replace(/,/g, ""));
      if (!Number.isFinite(n) || n < 0) throw new Error("金額與耐用年數要是不小於 0 的數字");
      out[key] = n;
      continue;
    }
    if (key === "asset_class_code" && text && !/^[0-9]{2}$/.test(text)) throw new Error("資產分類碼是 2 位數字");
    out[key] = text === "" ? null : text;
  }
  const h = input.holder as RegisterHolderInput | undefined;
  if (h && typeof h === "object") {
    if (h.kind === "STORE") {
      if (!h.storeId || !UUID.test(h.storeId)) throw new Error("請選擇門市");
      out.holder = { kind: "STORE", store_id: h.storeId };
    } else if (h.kind === "DEPARTMENT") {
      if (!h.departmentId || !UUID.test(h.departmentId)) throw new Error("請選擇使用單位");
      if (h.custodianEmployeeId && !UUID.test(h.custodianEmployeeId)) throw new Error("保管人格式錯誤");
      out.holder = { kind: "DEPARTMENT", department_id: h.departmentId, custodian_employee_id: h.custodianEmployeeId || null };
    } else if (h.kind === "WAREHOUSE") {
      if (!h.locationId || !UUID.test(h.locationId)) throw new Error("請選擇庫存位置");
      out.holder = { kind: "WAREHOUSE", location_id: h.locationId };
    } else throw new Error("放置處只能是門市、使用單位或庫存位置");
  }
  if (!Object.keys(out).length) throw new Error("沒有要修改的內容");
  return out;
}

/** 標籤分組（一次列印只能用同一種尺寸）：BIG 大標 100x40mm、SMALL 小標 25x15mm、NONE 存放處標籤、LEGACY 舊式 60x25mm（尚未指定品類的設備）。 */
export type LabelGroup = LabelSpec | "LEGACY";
export const LABEL_GROUP_LABELS: Record<LabelGroup, string> = { BIG: "大標 100×40 mm", SMALL: "小標 25×15 mm", NONE: "存放處標籤", LEGACY: "舊式 60×25 mm" };
export function labelGroupOf(spec: string | null | undefined): LabelGroup {
  return spec === "BIG" || spec === "SMALL" || spec === "NONE" ? spec : "LEGACY";
}
/** 計算每組張數，順序固定（大標、小標、存放處、舊式）。 */
export function countLabelGroups(items: Array<{ labelSpec?: string | null }>): Array<{ group: LabelGroup; count: number }> {
  const order: LabelGroup[] = ["BIG", "SMALL", "NONE", "LEGACY"];
  const counts = new Map<LabelGroup, number>();
  for (const it of items) counts.set(labelGroupOf(it.labelSpec), (counts.get(labelGroupOf(it.labelSpec)) || 0) + 1);
  return order.filter((g) => counts.has(g)).map((g) => ({ group: g, count: counts.get(g)! }));
}
/** 小標把設備卡號拆成「分類碼4＋日期8＋流水3」三行，窄標籤才放得下；格式不符就原樣一行。 */
export function splitAssetCode(code: string | null | undefined): string[] {
  const c = (code || "").trim();
  const m = /^([A-Z]{4})([0-9]{8})([0-9]{3})$/.exec(c);
  return m ? [m[1], m[2], m[3]] : c ? [c] : [];
}

// ---- 期初建檔預檢結果合併（格式檢查結果＋資料庫逐列結果）
export type OpeningDbRowResult = {
  row_no: number; name: string; quantity: number; part_code: string | null; part_created: boolean; part_changed: boolean; property_type: string;
  first_property_no: string | null; last_property_no: string | null; first_asset_code: string | null; last_asset_code: string | null; holder_kind: string;
  /** 第一期 B 組：本列 DPOS 貨號與品號主檔已有的貨號不同時的提示（維持原值）；沒有就是 null。 */
  dpos_warning?: string | null;
};
export type OpeningDbResult = { committed: boolean; already_imported?: boolean; batch_id?: string | null; total?: number; equipment_count?: number; errors: { row_no: number; error: string }[]; rows: OpeningDbRowResult[] };

export type OpeningPreviewRow = {
  rowNo: number; name: string; quantity: number; ok: boolean; errors: string[];
  partCode: string | null; partCreated: boolean; propertyType: string | null; firstPropertyNo: string | null; lastPropertyNo: string | null;
  firstAssetCode: string | null; lastAssetCode: string | null; holderKind: string | null;
  /** 第一期 B 組：DPOS 貨號與品號主檔不同時的警告（不擋匯入）。 */
  dposWarning?: string | null;
};

/** 把格式檢查結果與資料庫結果合成逐列預檢資料（純函式，可測）。 */
export function mergeOpeningResult(mapped: OpeningMapped[], db: OpeningDbResult): { rows: OpeningPreviewRow[]; summary: { total: number; okCount: number; errorCount: number; equipmentCount: number } } {
  const dbErrors = new Map<number, string>(db.errors.map((e) => [e.row_no, e.error]));
  const dbRows = new Map<number, OpeningDbRowResult>(db.rows.map((x) => [x.row_no, x]));
  const rows: OpeningPreviewRow[] = mapped.map((r) => {
    const errors = r.row ? (dbErrors.has(r.row_no) ? [dbErrors.get(r.row_no)!] : []) : r.errors;
    const d = dbRows.get(r.row_no);
    return {
      rowNo: r.row_no, name: r.name, quantity: r.quantity, ok: !errors.length, errors,
      partCode: d?.part_code ?? null, partCreated: !!d?.part_created, propertyType: d?.property_type ?? null,
      firstPropertyNo: d?.first_property_no ?? null, lastPropertyNo: d?.last_property_no ?? null,
      firstAssetCode: d?.first_asset_code ?? null, lastAssetCode: d?.last_asset_code ?? null, holderKind: d?.holder_kind ?? null,
      dposWarning: d?.dpos_warning ?? null,
    };
  });
  const errorCount = rows.filter((r) => !r.ok).length;
  return { rows, summary: { total: rows.length, okCount: rows.length - errorCount, errorCount, equipmentCount: rows.filter((r) => r.ok).reduce((s, r) => s + r.quantity, 0) } };
}

