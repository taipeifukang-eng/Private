// 財產目錄、建檔確認、期初建檔共用的型別與小工具（純前端，不碰 API）。
export type { CatalogRow } from "../../../lib/workspace/general-affairs/property-register-rules";
export { EQUIPMENT_STATUS_LABELS, HOLDER_LABELS, REGISTRATION_LABELS, brandSerialText, onboardingStatusText, propertyTypeText, specModelText } from "../../../lib/workspace/general-affairs/property-register-rules";

export { ONBOARDING_LABEL, ONBOARDING_STATUSES } from "../../../lib/workspace/general-affairs/asset-fields";

export type PropertyRef = {
  stores: { id: string; store_code: string; store_name: string; short_name: string | null }[];
  departments: { id: string; code: string; name: string }[];
  locations: { id: string; code: string | null; name: string; location_type: string }[];
  assetClasses: { code: string; name: string }[];
  mgmtCategories: { code: string; name: string }[];
  itemCategories: { id: string; code: string; name: string; mgmt_code: string }[];
  canManage?: boolean;
};

export type PropertyEvent = {
  id: string; event_type: string; from_value: string | null; to_value: string | null; voided_property_no: string | null; new_property_no: string | null;
  reason: string | null; actor_name: string | null; created_at: string;
};

export const EVENT_LABELS: Record<string, string> = {
  JUDGEMENT_CHANGED: "改判斷", PROPERTY_NO_VOIDED: "舊財產編號作廢", PROPERTY_NO_ISSUED: "產生財產編號", INSTALL_CHANGED: "安裝位置變更", REGISTRATION_CONFIRMED: "建檔確認", ASSET_CLASS_SET: "選資產分類碼",
};

export const money = (n: number | null | undefined) => (n === null || n === undefined ? "—" : n.toLocaleString("zh-TW", { maximumFractionDigits: 2 }));
export const storeText = (s: { store_code: string; store_name: string; short_name: string | null }) => `${s.store_code} ${s.short_name || s.store_name}`;
export const dateTime = (v: string) => {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString("zh-TW", { hour12: false });
};
