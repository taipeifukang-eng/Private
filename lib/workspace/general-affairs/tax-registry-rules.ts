// 廠商統編官方查核：純函式（解析政府 API 回應、狀態判斷、名稱比對、畫面標示文字）。
// 無任何相依網路或資料庫；伺服端模組（tax-registry.ts）、Vue 頁面與單元測試共用。
// 來源：財政部稅籍（FIA_BIZ）→ 財政部非營利事業機關團體（FIA_NONBIZ）→ 各級學校（FIA_SCHOOL）→ 經濟部商工登記（GCIS）。
import { normalizeTaxId, normalizeVendorName, taxIdChecksumOk } from "./vendor-rules";

export type RegistrySource = "FIA_BIZ" | "FIA_NONBIZ" | "FIA_SCHOOL" | "GCIS";
export const REGISTRY_SOURCES: readonly RegistrySource[] = ["FIA_BIZ", "FIA_NONBIZ", "FIA_SCHOOL", "GCIS"];
export const REGISTRY_SOURCE_LABELS: Record<RegistrySource, string> = {
  FIA_BIZ: "財政部稅籍登記",
  FIA_NONBIZ: "財政部非營利事業機關團體",
  FIA_SCHOOL: "財政部各級學校",
  GCIS: "經濟部商工登記",
};

/** 查詢結果（伺服端對外回傳，也是前端即時查核看到的樣子）。 */
export type RegistryLookupStatus = "FOUND" | "DISSOLVED" | "NOT_FOUND" | "UNAVAILABLE" | "CHECKSUM_INVALID";
export type RegistryLookup = {
  status: RegistryLookupStatus;
  ban: string;
  source: RegistrySource | null;
  name: string | null;
  address: string | null;
  /** 總機構統編（只有分支機構才有；與自己相同或空白一律是 null）。 */
  hq_tax_id: string | null;
  hq_name: string | null;
  /** 官方狀態文字（例如「核准設立」「解散」「註銷稅籍」），沒有就 null。 */
  status_desc: string | null;
};

/** 存在廠商資料上的核對狀態（registry_status）。CHECKSUM_INVALID 只會出現在「既有資料統編檢查碼本來就錯」的重新查核。 */
export type RegistryStatus = "MATCH" | "NAME_MISMATCH" | "NOT_FOUND" | "DISSOLVED" | "UNAVAILABLE" | "CHECKSUM_INVALID";
export const REGISTRY_STATUSES: readonly RegistryStatus[] = ["MATCH", "NAME_MISMATCH", "NOT_FOUND", "DISSOLVED", "UNAVAILABLE", "CHECKSUM_INVALID"];

export const emptyLookup = (ban: string, status: RegistryLookupStatus, extra: Partial<RegistryLookup> = {}): RegistryLookup => ({
  status, ban, source: null, name: null, address: null, hq_tax_id: null, hq_name: null, status_desc: null, ...extra,
});

// ---------------------------------------------------------------- 統編
/** 統編字串整理：全形轉半角、去空白（與廠商表單、資料庫 ga_vd_norm_tax 同一套；不去連字號，帶連字號的輸入一律當格式錯誤，畫面提示與儲存檢查才會一致）。 */
export const cleanBan = (v: unknown) => normalizeTaxId(v);
export const isCompleteBan = (v: unknown) => /^[0-9]{8}$/.test(cleanBan(v));
/** 8 碼且檢查碼正確。 */
export const banChecksumOk = (v: unknown) => taxIdChecksumOk(cleanBan(v));

// ---------------------------------------------------------------- 解析政府 API 回應
const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).normalize("NFKC").trim();
  return s ? s : null;
};
/** 官方地址裡有全形數字與符號（例如「１號」），一律轉半角方便閱讀與比對。 */
const addr = (v: unknown) => str(v);

/** 財政部稅籍（businessRegistration/{ban}）：200 JSON；總機構統編空字串或與自己相同代表本身就是總機構。 */
export function parseFiaBusiness(ban: string, json: any): RegistryLookup | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  if (cleanBan(json.ban) !== ban) return null;
  const name = str(json.businessNm);
  if (!name) return null;
  const hq = cleanBan(json.headquartersBan);
  return emptyLookup(ban, "FOUND", {
    source: "FIA_BIZ",
    name,
    address: addr(json.businessAddress),
    hq_tax_id: hq && hq !== ban && /^[0-9]{8}$/.test(hq) ? hq : null,
    status_desc: "營業中（稅籍有效）",
  });
}

const DISSOLVED_RE = /(註銷|撤銷|廢止|解散|歇業|停業|破產|清算|撤回|終止|合併消滅|裁撤)/;
/** 把「撤銷歇業」「取消停業」「撤回解散」「核准復業」這類「結束不營業」的字樣拿掉再判斷（它們代表恢復營業，不是解散）。 */
const REVERSAL_RE = /(撤銷|取消|撤回|廢止)(歇業|停業|解散|註銷|廢止)|(申請|核准|辦理)?(復業|恢復營業)/g;
/** 狀態文字是否代表已不存在（解散、撤銷、廢止、註銷、歇業、停業…）。「撤銷歇業」「申請復業」「變更」之類不算。 */
export const isDissolvedDesc = (desc: string | null | undefined) => !!desc && DISSOLVED_RE.test(desc.replace(REVERSAL_RE, ""));

/** 財政部非營利事業機關團體（nonBusinessUnit/{ban}）：{ban, unitNm, hsnNm（縣市）, modifyReason}。最後異動是註銷、撤銷、歇業就視為已解散。 */
export function parseFiaNonBusiness(ban: string, json: any): RegistryLookup | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  if (cleanBan(json.ban) !== ban) return null;
  const name = str(json.unitNm);
  if (!name) return null;
  const reason = str(json.modifyReason);
  const gone = isDissolvedDesc(reason);
  return emptyLookup(ban, gone ? "DISSOLVED" : "FOUND", { source: "FIA_NONBIZ", name, address: null, status_desc: gone ? reason : "非營利事業機關團體（登記有效）" });
}

/** 財政部各級學校（schoolBanData/{ban}）：{ban, unitNm, hsnNm, modifyReasonNm}。 */
export function parseFiaSchool(ban: string, json: any): RegistryLookup | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  if (cleanBan(json.ban) !== ban) return null;
  const name = str(json.unitNm);
  if (!name) return null;
  const reason = str(json.modifyReasonNm);
  const gone = isDissolvedDesc(reason);
  return emptyLookup(ban, gone ? "DISSOLVED" : "FOUND", { source: "FIA_SCHOOL", name, address: null, status_desc: gone ? reason : "學校（登記有效）" });
}

/** 經濟部商工登記：回傳陣列（查無時是空字串或空陣列，由呼叫端先處理成 null／[]）。核准設立以外（解散、撤銷、廢止…）視為已解散。 */
export function parseGcis(ban: string, json: any): RegistryLookup | null {
  const arr = Array.isArray(json) ? json : json && typeof json === "object" ? [json] : [];
  const row = arr.find((r: any) => r && cleanBan(r.Business_Accounting_NO) === ban);
  if (!row) return null;
  const name = str(row.Company_Name);
  if (!name) return null;
  const desc = str(row.Company_Status_Desc);
  return emptyLookup(ban, isDissolvedDesc(desc) ? "DISSOLVED" : "FOUND", { source: "GCIS", name, address: addr(row.Company_Location), status_desc: desc });
}

// ---------------------------------------------------------------- 名稱比對
/** 比對用名稱：沿用 normalizeVendorName（與資料庫 ga_vd_norm_name 同一套），再把「臺」統一成「台」（官方資料兩種寫法都有）。 */
export function normalizeOfficialName(v: unknown): string {
  return normalizeVendorName(v).replace(/臺/g, "台");
}

/**
 * 廠商名稱、發票抬頭或任一別名正規化後與官方名稱相同 → true。
 * 官方名稱是分支機構時，與總機構名稱相同也算相符（例如廠商登記「台灣電力股份有限公司」，統編是台北南區營業處的）。
 * 別名欄位可以放多個，用頓號、逗號、斜線、分號分隔。
 */
export function namesMatchOfficial(
  official: { name: string | null; hq_name?: string | null },
  mine: { name?: string | null; billing_title?: string | null; alias?: string | null },
): boolean {
  const targets = [official.name, official.hq_name].map(normalizeOfficialName).filter(Boolean);
  if (!targets.length) return false;
  const aliasParts = String(mine.alias ?? "").split(/[、,，;；/／\n]/);
  const candidates = [mine.name, mine.billing_title, mine.alias, ...aliasParts].map(normalizeOfficialName).filter(Boolean);
  return candidates.some((c) => targets.includes(c));
}

/** 查詢結果 + 廠商現有名稱 → 要存的核對狀態。 */
export function registryStatusFor(
  lookup: Pick<RegistryLookup, "status" | "name" | "hq_name">,
  mine: { name?: string | null; billing_title?: string | null; alias?: string | null },
): RegistryStatus {
  switch (lookup.status) {
    case "FOUND": return namesMatchOfficial(lookup, mine) ? "MATCH" : "NAME_MISMATCH";
    case "DISSOLVED": return "DISSOLVED";
    case "NOT_FOUND": return "NOT_FOUND";
    case "CHECKSUM_INVALID": return "CHECKSUM_INVALID";
    default: return "UNAVAILABLE";
  }
}

/** 官方名稱已經與目前欄位值相同（正規化後）。 */
export const sameOfficialName = (a: unknown, b: unknown) => !!normalizeOfficialName(a) && normalizeOfficialName(a) === normalizeOfficialName(b);

// ---------------------------------------------------------------- 存進資料庫的內容
export type RegistryPayload = {
  status: RegistryStatus;
  /** 只在政府網站連不上、資料庫保留上一次官方資料時使用：依已存的官方名稱重算出的核對狀態（MATCH／NAME_MISMATCH），讓改名後的標示不會過期。 */
  kept_status?: "MATCH" | "NAME_MISMATCH";
  source: RegistrySource | null;
  name: string | null;
  address: string | null;
  hq_tax_id: string | null;
  hq_name: string | null;
  status_desc: string | null;
};
/** 伺服端組出傳給 ga_vendor_registry_apply 的內容（只有伺服端 API 層會呼叫，前端送來的任何查核欄位一律忽略）。 */
export function registryPayload(lookup: RegistryLookup, mine: { name?: string | null; billing_title?: string | null; alias?: string | null }): RegistryPayload {
  return {
    status: registryStatusFor(lookup, mine),
    source: lookup.source,
    name: lookup.name,
    address: lookup.address,
    hq_tax_id: lookup.hq_tax_id,
    hq_name: lookup.hq_name,
    status_desc: lookup.status === "CHECKSUM_INVALID" ? "統一編號檢查碼錯誤" : lookup.status_desc,
  };
}

/** 政府網站連不上而保留上一次結果時：依廠商已存的官方名稱與目前名稱重算核對狀態；上一次不是 MATCH／NAME_MISMATCH（或沒存官方名稱）就回 undefined。 */
export function keptStatusFor(
  vendor: { registry_status?: string | null; registry_name?: string | null; registry_hq_name?: string | null },
  mine: { name?: string | null; billing_title?: string | null; alias?: string | null },
): "MATCH" | "NAME_MISMATCH" | undefined {
  if (vendor.registry_status !== "MATCH" && vendor.registry_status !== "NAME_MISMATCH") return undefined;
  if (!vendor.registry_name) return undefined;
  return namesMatchOfficial({ name: vendor.registry_name, hq_name: vendor.registry_hq_name ?? null }, mine) ? "MATCH" : "NAME_MISMATCH";
}

// ---------------------------------------------------------------- 畫面標示
export type RegistryTone = "ok" | "warn" | "bad" | "muted";
export const REGISTRY_LABELS: Record<RegistryStatus, string> = {
  MATCH: "已核對官方登記",
  NAME_MISMATCH: "名稱與官方不符",
  NOT_FOUND: "官方查無",
  DISSOLVED: "已解散",
  UNAVAILABLE: "暫時無法查核",
  CHECKSUM_INVALID: "統編檢查碼錯誤",
};
export const REGISTRY_TONES: Record<RegistryStatus, RegistryTone> = { MATCH: "ok", NAME_MISMATCH: "warn", NOT_FOUND: "bad", DISSOLVED: "bad", UNAVAILABLE: "muted", CHECKSUM_INVALID: "bad" };

/** 列表與詳情的標示：沒查過是「未查核」；已核對加日期（台北日期）。 */
export function registryBadge(status: string | null | undefined, checkedAt: string | null | undefined): { label: string; tone: RegistryTone; status: RegistryStatus | "NONE" } {
  if (!status || !(REGISTRY_STATUSES as readonly string[]).includes(status)) return { label: "未查核", tone: "muted", status: "NONE" };
  const s = status as RegistryStatus;
  const day = checkedAt ? taipeiDay(checkedAt) : "";
  const label = s === "MATCH" && day ? `${REGISTRY_LABELS.MATCH} ${day}` : REGISTRY_LABELS[s];
  return { label, tone: REGISTRY_TONES[s], status: s };
}
function taipeiDay(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(t));
  const g = (k: string) => p.find((x) => x.type === k)?.value || "";
  return `${g("year")}-${g("month")}-${g("day")}`;
}

/** 表單即時查核下方的一行文字。 */
export function lookupSummary(l: RegistryLookup): { tone: RegistryTone; text: string } {
  switch (l.status) {
    case "FOUND": return { tone: "ok", text: `✓ ${l.name}${hqText(l)}` };
    case "DISSOLVED": return { tone: "bad", text: `官方登記已${l.status_desc ? `「${l.status_desc}」` : "解散或撤銷"}：${l.name}${hqText(l)}` };
    case "NOT_FOUND": return { tone: "bad", text: "官方查無這個統一編號（財政部稅籍、非營利事業、學校與經濟部登記都沒有）" };
    case "CHECKSUM_INVALID": return { tone: "bad", text: "統一編號檢查碼錯誤，請確認是否輸入正確" };
    default: return { tone: "muted", text: "暫時無法查核（政府網站連不上），仍可儲存，稍後可在廠商詳情按「重新查核」" };
  }
}
function hqText(l: RegistryLookup) {
  if (!l.hq_tax_id) return "";
  return `（總機構 ${l.hq_tax_id}${l.hq_name ? " " + l.hq_name : ""}）`;
}

// ---------------------------------------------------------------- 差異清單（scripts/ga-vendor-registry-report.cjs 與測試共用）
export type RegistryDiffKind = "CHECKSUM_INVALID" | "NOT_FOUND" | "DISSOLVED" | "NAME_MISMATCH" | "UNAVAILABLE";
export const REGISTRY_DIFF_LABELS: Record<RegistryDiffKind, string> = {
  CHECKSUM_INVALID: "檢查碼錯誤", NOT_FOUND: "官方查無", DISSOLVED: "已解散或撤銷", NAME_MISMATCH: "名稱不符", UNAVAILABLE: "查不到結果（連線失敗）",
};
/** 一家廠商對照官方結果後的差異類型；完全相符回 null。 */
export function diffKindOf(lookup: RegistryLookup, mine: { name?: string | null; billing_title?: string | null; alias?: string | null }): RegistryDiffKind | null {
  const s = registryStatusFor(lookup, mine);
  return s === "MATCH" ? null : s;
}

/**
 * 從官方地址拆出縣市與行政區（例：新北市板橋區… → 新北市／板橋區）。
 * 先去掉所有空白（含全形空白，財政部資料常見「新竹市東　區」）；臺／台原樣保留；
 * 行政區只取緊接縣市後的最短「…區／鄉／鎮／市」，不會把里或路名當行政區。
 * 認不出縣市回 null；縣市認得、行政區認不出時 district 為空字串。
 */
export function parseTwAddress(address: string | null | undefined): { city: string; district: string } | null {
  const s = String(address ?? "").replace(/[\s\u3000]+/g, "");
  const c = /^([^\d區鄉鎮市縣]{2}[市縣])/.exec(s);
  if (!c) return null;
  const rest = s.slice(c[1].length);
  const d = /^([^\d區鄉鎮市縣路街里]{1,3}[區鄉鎮市])/.exec(rest);
  let district = d ? d[1] : "";
  // 「新市區」這類名稱：第一個字尾是「市」但後面緊接「區」，整個才是行政區
  if (d && district.endsWith("市") && rest[district.length] === "區") district += "區";
  return { city: c[1], district };
}
