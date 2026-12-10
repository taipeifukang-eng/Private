// 料件（品號）表單 <-> API 欄位轉換（新增頁與列表編輯共用）。
import { LABEL_NOTE_MAX } from "../../../lib/workspace/general-affairs/label-hint-rules";
import { DPOS_CODE_MAX, DPOS_CODE_TOO_LONG_MESSAGE, WARRANTY_MONTHS_MAX, WARRANTY_REQUIRED_MESSAGE } from "../../../lib/workspace/general-affairs/item-master-rules";

export type PartFormValue = {
  name: string; part_code: string; barcode: string; brand: string; model: string; specification: string; description: string;
  base_unit: string; purchase_unit: string; purchase_to_base_rate: string; minimum_issue_qty: string;
  allow_fractional_issue: boolean; allow_unpacking: boolean; tags: string; notes: string; is_active: boolean;
  /** 預設保固月數（建卡時帶入；品類勾「保固必填」時一定要填，0 也算有填）。空字串 = 沒填。 */
  default_warranty_months: string;
  /** 貼標位置說明（最多 200 字；店長貼標待辦會顯示）。 */
  label_position_note: string;
  /** 商品主檔：品類（決定品號）。新增時選品類由系統取號；既有舊料件用「指定品類並改成新品號」。 */
  item_category_id: string;
  /** 改號前的舊代碼（唯讀顯示）。 */
  legacy_part_code: string;
  /** DPOS 貨號（選填、不唯一；一個品號一格）。 */
  dpos_code: string;
};

/** 新格式品號（管理分類 2 碼 + 品類英文 4 碼 + 流水 3 碼，例 01MONI001）。 */
export const isNewPartCode = (code: string | null | undefined) => /^[0-9]{2}[A-Z]{4}[0-9]{3}$/.test(String(code ?? ""));

export function emptyPart(): PartFormValue {
  return {
    name: "", part_code: "", barcode: "", brand: "", model: "", specification: "", description: "",
    base_unit: "", purchase_unit: "", purchase_to_base_rate: "", minimum_issue_qty: "1",
    allow_fractional_issue: false, allow_unpacking: false, tags: "", notes: "", is_active: true, default_warranty_months: "", label_position_note: "", item_category_id: "", legacy_part_code: "", dpos_code: "",
  };
}

export function partFromRow(row: Record<string, any>): PartFormValue {
  const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  return {
    name: s(row.name), part_code: s(row.part_code), barcode: s(row.barcode), brand: s(row.brand),
    model: s(row.model), specification: s(row.specification), description: s(row.description), base_unit: s(row.base_unit),
    purchase_unit: s(row.purchase_unit), purchase_to_base_rate: s(row.purchase_to_base_rate), minimum_issue_qty: s(row.minimum_issue_qty || 1),
    allow_fractional_issue: !!row.allow_fractional_issue, allow_unpacking: !!row.allow_unpacking,
    tags: Array.isArray(row.tags) ? row.tags.join(", ") : "", notes: s(row.notes), is_active: row.is_active !== false, default_warranty_months: s(row.default_warranty_months), label_position_note: s(row.label_position_note),
    item_category_id: s(row.item_category_id), legacy_part_code: s(row.legacy_part_code), dpos_code: s(row.dpos_code),
  };
}

/** 表單 -> API 內容。canSeeNotes 為 false 時不送 notes（避免把看不到的備註清空）；locked 時不送單位欄位。 */
export function partPayload(v: PartFormValue, opts: { canSeeNotes: boolean; unitLocked?: boolean; creating?: boolean }) {
  const out: Record<string, unknown> = {
    name: v.name, part_code: v.part_code, barcode: v.barcode, brand: v.brand, model: v.model,
    specification: v.specification, description: v.description, minimum_issue_qty: v.minimum_issue_qty,
    allow_fractional_issue: v.allow_fractional_issue, allow_unpacking: v.allow_unpacking,
    tags: v.tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean), is_active: v.is_active,
    default_warranty_months: v.default_warranty_months.trim() === "" ? null : Number(v.default_warranty_months),
    label_position_note: v.label_position_note,
    dpos_code: v.dpos_code,
  };
  // 品號：新增時選了品類就由系統取號（不送代碼）；新格式品號由系統產生，編輯時不送；舊代碼未指定品類前仍可編輯。
  if (opts.creating && v.item_category_id) {
    out.item_category_id = v.item_category_id;
    delete out.part_code;
  } else if (isNewPartCode(v.part_code)) {
    delete out.part_code;
  }
  if (!opts.unitLocked) {
    out.base_unit = v.base_unit;
    out.purchase_unit = v.purchase_unit;
    out.purchase_to_base_rate = v.purchase_unit ? v.purchase_to_base_rate : "";
  }
  if (opts.canSeeNotes) out.notes = v.notes;
  return out;
}

/** requiresWarranty：所選品類勾了「保固必填」（沒傳就不在畫面檢查，由伺服器擋）。 */
export function validatePartForm(v: PartFormValue, opts: { creating?: boolean; requiresWarranty?: boolean } = {}) {
  const errors: Record<string, string> = {};
  if (opts.creating && !v.item_category_id) errors.item_category_id = "請選擇品類（品號由品類自動產生）";
  if (!v.name.trim()) errors.name = "請輸入料件名稱";
  const w = v.default_warranty_months.trim();
  if (w !== "") {
    const n = Number(w);
    if (!Number.isInteger(n) || n < 0 || n > WARRANTY_MONTHS_MAX) errors.default_warranty_months = `預設保固月數請填 0 到 ${WARRANTY_MONTHS_MAX} 的整數`;
  } else if (opts.requiresWarranty) errors.default_warranty_months = WARRANTY_REQUIRED_MESSAGE;
  if (Array.from(v.dpos_code.trim()).length > DPOS_CODE_MAX) errors.dpos_code = DPOS_CODE_TOO_LONG_MESSAGE;
  if (Array.from(v.label_position_note.trim()).length > LABEL_NOTE_MAX) errors.label_position_note = `貼標位置說明最多 ${LABEL_NOTE_MAX} 字`;
  if (!v.base_unit.trim()) errors.base_unit = "請輸入基本庫存單位";
  if (v.purchase_unit.trim() && v.purchase_unit.trim().toUpperCase() !== v.base_unit.trim().toUpperCase()) {
    const r = Number(v.purchase_to_base_rate);
    if (!(r > 0)) errors.purchase_to_base_rate = "填寫採購單位時，換算率必須大於 0";
  }
  return errors;
}
