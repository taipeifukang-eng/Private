// 到期提醒看板與耐用年限的純規則（總務第二批 E 組，規格 ga-phase1-spec.md 第 5.1 節）。
// 資料庫函式 ga_due_items 與這裡用同一套判斷：Vue、API、單元測試共用，不含 Next.js 與資料庫相依。
import { WARRANTY_EXPIRING_DAYS, addDays, taipeiToday } from "./asset-fields";
import { csvCell } from "./inventory-stock-rules";
import { isUuid } from "./rules";

// ---------------------------------------------------------------- 常數
/** 看板往後看幾天（問卷 e2：三種提醒都在 90 天內進看板）。 */
export const DUE_HORIZON_DAYS = 90;
/** 保固管理頁「即將到期」＝看板 d30，分界沿用保固頁的 30 天（單一來源）。 */
export const DUE_SOON_DAYS = WARRANTY_EXPIRING_DAYS;

export const DUE_SOURCES = ["VENDOR_CONTRACT", "EQUIPMENT_WARRANTY", "EQUIPMENT_LIFE"] as const;
export type DueSource = (typeof DUE_SOURCES)[number];
export const DUE_SOURCE_LABELS: Record<DueSource, string> = {
  VENDOR_CONTRACT: "廠商合約",
  EQUIPMENT_WARRANTY: "設備保固",
  EQUIPMENT_LIFE: "設備年限",
};
/** 來源分頁上的短名稱。 */
export const DUE_SOURCE_TAB_LABELS: Record<DueSource, string> = { VENDOR_CONTRACT: "合約", EQUIPMENT_WARRANTY: "保固", EQUIPMENT_LIFE: "年限" };
export const DUE_SOURCE_KEYS: Record<DueSource, "due_contract" | "due_warranty" | "due_life"> = {
  VENDOR_CONTRACT: "due_contract",
  EQUIPMENT_WARRANTY: "due_warranty",
  EQUIPMENT_LIFE: "due_life",
};

export const DUE_TABS = ["overdue", "d30", "d60", "d90"] as const;
export type DueTab = (typeof DUE_TABS)[number];
/** 看板頁籤＋「逾期加 30 天內」（首頁三格點進來用）與全部。 */
export const DUE_TAB_FILTERS = ["all", "overdue", "d30", "d60", "d90", "within30"] as const;
export type DueTabFilter = (typeof DUE_TAB_FILTERS)[number];
export const DUE_TAB_LABELS: Record<DueTab, string> = { overdue: "已逾期", d30: "30 天內", d60: "31～60 天", d90: "61～90 天" };

export const DUE_STATUSES = ["PENDING", "IN_PROGRESS", "DONE", "NOT_NEEDED"] as const;
export type DueStatus = (typeof DUE_STATUSES)[number];
export const DUE_STATUS_LABELS: Record<DueStatus, string> = { PENDING: "待處理", IN_PROGRESS: "處理中", DONE: "已完成", NOT_NEEDED: "不需處理" };
/** 看板處理狀態篩選：open＝待處理與處理中（預設，已完成與不需處理就移出看板）。 */
export const DUE_STATUS_FILTERS = ["open", "all", ...DUE_STATUSES] as const;
export type DueStatusFilter = (typeof DUE_STATUS_FILTERS)[number];
/** 還在看板上的處理狀態。 */
export const DUE_OPEN_STATUSES: readonly DueStatus[] = ["PENDING", "IN_PROGRESS"];

export const DUE_BATCH_LIMIT = 200;
export const DUE_NOTE_MAX = 500;
export const DUE_REASON_MAX = 200;
export const DUE_LIFE_FILTER_MAX_IDS = 5000;

export const LIFE_UNSET_REASONS = ["NO_LIFE", "NO_PURCHASED_AT"] as const;
export type LifeUnsetReason = (typeof LIFE_UNSET_REASONS)[number];
export const LIFE_UNSET_LABELS: Record<LifeUnsetReason, string> = { NO_LIFE: "沒有耐用年數", NO_PURCHASED_AT: "沒有取得日" };
/** 保固日未填附表的列用的缺少項目（不屬於年限篩選）。 */
export const WARRANTY_UNSET_REASON = "NO_WARRANTY_END" as const;
export const WARRANTY_UNSET_LABEL = "有保固但沒填保固到期日";

/** 設備清單「年限到期」篩選選項（value 傳給 API 的 lifeDue）。 */
export const LIFE_DUE_FILTERS = ["overdue", "d30", "d60", "d90", "within30", "within90"] as const;
export type LifeDueFilter = (typeof LIFE_DUE_FILTERS)[number];
export const LIFE_DUE_FILTER_LABELS: Record<LifeDueFilter, string> = {
  overdue: "年限已逾期", d30: "年限 30 天內到期", d60: "年限 31～60 天內到期", d90: "年限 61～90 天內到期", within30: "年限已逾期或 30 天內到期", within90: "年限已逾期或 90 天內到期",
};

export const DUE_MESSAGES = {
  noView: "沒有查看到期提醒的權限",
  manageRequired: "只有總務可以標示到期提醒的處理狀態，店長只能留備註",
  reasonRequired: "標示「不需處理」必須填寫原因",
  noteRequired: "請輸入備註內容",
  noItems: "請選擇要處理的項目",
  tooMany: `一次最多標示 ${DUE_BATCH_LIMIT} 筆，請分批處理`,
  rangeTooLarge: "範圍太大，請先選門市",
  boardHelp: "已退役、已報廢的設備不列入；到期日當天結束才算逾期；續約或展延保固後（到期日改變）會重新提醒；已完成與不需處理的項目會從看板移出。",
  warrantyPageNote: "到期提醒看板不含已退役、已報廢設備，所以這裡的筆數可能比看板多。",
} as const;

// ---------------------------------------------------------------- 日期與頁籤
const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Math.floor(Date.parse(date + "T00:00:00Z") / DAY_MS);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (v: unknown): v is string => typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z")) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;

/** 剩餘天數＝到期日 − 台北今天；負數才是逾期（到期日當天不算逾期）。 */
export function daysLeft(due: string, now: Date = new Date()): number {
  return dayNumber(due) - dayNumber(taipeiToday(now));
}

/** 剩餘天數 → 頁籤：<0 已逾期、0～30、31～60、61～90；超過 90 天不進看板（回 null）。同一筆只在一個頁籤。 */
export function dueTab(days: number): DueTab | null {
  if (!Number.isFinite(days)) return null;
  if (days < 0) return "overdue";
  if (days <= DUE_SOON_DAYS) return "d30";
  if (days <= 60) return "d60";
  if (days <= DUE_HORIZON_DAYS) return "d90";
  return null;
}

/** 頁籤篩選是否包含這個剩餘天數（all＝90 天內含逾期；within30＝逾期＋30 天內）。 */
export function tabIncludes(filter: DueTabFilter, days: number): boolean {
  const tab = dueTab(days);
  if (!tab) return false;
  if (filter === "all") return true;
  if (filter === "within30") return tab === "overdue" || tab === "d30";
  return tab === filter;
}

/** 看板文字：逾期顯示「逾期 N 天」，當天「今天到期」，其餘「N 天後到期」。 */
export function daysLeftText(days: number): string {
  if (days < 0) return `逾期 ${-days} 天`;
  if (days === 0) return "今天到期";
  return `${days} 天後到期`;
}

// ---------------------------------------------------------------- 耐用年數與年限到期日
/** 有效耐用年數：單件優先、否則品類預設；0 視同未設。與資料庫 ga_due_eff_life 同義。 */
export function effectiveLifeYears(equipmentYears: unknown, categoryYears: unknown): number | null {
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  const e = num(equipmentYears);
  const c = num(categoryYears);
  const picked = e !== null && !Number.isNaN(e) ? e : c !== null && !Number.isNaN(c) ? c : null;
  return picked !== null && picked > 0 ? picked : null;
}

/** 年限到期日＝取得日＋round(年數×12) 個月，月底自動收斂（1/31＋1 個月＝2/28 或 2/29）。與資料庫 ga_due_life_date 同義；缺取得日或年數回 null。 */
export function lifeDueDate(purchasedAt: string | null | undefined, years: number | null | undefined): string | null {
  if (!purchasedAt || !isIsoDate(purchasedAt) || years === null || years === undefined || !(years > 0)) return null;
  const months = Math.round(years * 12);
  const [y, m, d] = purchasedAt.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const ty = Math.floor(total / 12);
  const tm = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${String(ty).padStart(4, "0")}-${String(tm).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** 設備的年限狀態：ok（可算）、no_life（沒耐用年數）、no_purchased_at（有年數但沒取得日）。 */
export function lifeState(purchasedAt: string | null | undefined, years: number | null | undefined): "ok" | "no_life" | "no_purchased_at" {
  if (years === null || years === undefined || !(years > 0)) return "no_life";
  if (!purchasedAt) return "no_purchased_at";
  return "ok";
}

// ---------------------------------------------------------------- 篩選與輸入驗證
export type DueFilters = { source: DueSource | ""; tab: DueTabFilter; status: DueStatusFilter; storeId: string; q: string };

/** 解析看板查詢參數；格式錯誤丟 Error（中文訊息，API 轉成 400）。 */
export function parseDueFilters(p: URLSearchParams): DueFilters {
  const source = (p.get("source") || "").trim();
  const tab = (p.get("tab") || "all").trim() || "all";
  const status = (p.get("status") || "open").trim() || "open";
  const storeId = (p.get("storeId") || "").trim();
  const q = (p.get("q") || "").trim().slice(0, 100);
  if (source && !(DUE_SOURCES as readonly string[]).includes(source)) throw new Error("提醒來源不正確");
  if (!(DUE_TAB_FILTERS as readonly string[]).includes(tab)) throw new Error("頁籤不正確");
  if (!(DUE_STATUS_FILTERS as readonly string[]).includes(status)) throw new Error("處理狀態不正確");
  if (storeId && !isUuid(storeId)) throw new Error("門市格式不正確");
  return { source: source as DueSource | "", tab: tab as DueTabFilter, status: status as DueStatusFilter, storeId, q };
}

export type DueItemRef = { source: DueSource; ref_id: string; due_date: string };
export type StatusPayload = { items: DueItemRef[]; status: DueStatus; reason: string | null; note: string | null };

/** 驗證批次標狀態的請求內容；錯誤丟 Error（中文訊息）。 */
export function validateStatusPayload(body: Record<string, any>): StatusPayload {
  const status = String(body.status || "");
  if (!(DUE_STATUSES as readonly string[]).includes(status)) throw new Error("處理狀態不正確");
  const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : null;
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : null;
  if (status === "NOT_NEEDED" && !reason) throw new Error(DUE_MESSAGES.reasonRequired);
  if (reason && reason.length > DUE_REASON_MAX) throw new Error(`原因最多 ${DUE_REASON_MAX} 字`);
  if (note && note.length > DUE_NOTE_MAX) throw new Error(`備註最多 ${DUE_NOTE_MAX} 字`);
  const raw = body.items;
  if (!Array.isArray(raw) || !raw.length) throw new Error(DUE_MESSAGES.noItems);
  if (raw.length > DUE_BATCH_LIMIT) throw new Error(DUE_MESSAGES.tooMany);
  const items = raw.map((r) => {
    const source = String(r?.source || "");
    if (!(DUE_SOURCES as readonly string[]).includes(source) || !isUuid(r?.ref_id) || !isIsoDate(r?.due_date)) throw new Error("要處理的項目格式不正確");
    return { source: source as DueSource, ref_id: r.ref_id as string, due_date: r.due_date as string };
  });
  return { items, status: status as DueStatus, reason: status === "NOT_NEEDED" ? reason : null, note };
}

export function validateNotePayload(body: Record<string, any>): DueItemRef & { note: string } {
  const source = String(body.source || "");
  if (!(DUE_SOURCES as readonly string[]).includes(source) || !isUuid(body.ref_id) || !isIsoDate(body.due_date)) throw new Error("項目格式不正確");
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (!note) throw new Error(DUE_MESSAGES.noteRequired);
  if (note.length > DUE_NOTE_MAX) throw new Error(`備註最多 ${DUE_NOTE_MAX} 字`);
  return { source: source as DueSource, ref_id: body.ref_id, due_date: body.due_date, note };
}

/** 品類預設耐用年數批次填寫：每項 {category_id, years}，年數 >0、≤99、最多一位小數。 */
export function validateLifeDefaults(body: Record<string, any>): { items: { category_id: string; years: number }[]; overwrite: boolean } {
  const raw = body.items;
  if (!Array.isArray(raw) || !raw.length) throw new Error("請選擇要填寫的品類");
  if (raw.length > DUE_BATCH_LIMIT) throw new Error(`一次最多 ${DUE_BATCH_LIMIT} 個品類`);
  const items = raw.map((r) => {
    const years = Number(r?.years);
    if (!isUuid(r?.category_id)) throw new Error("品類格式不正確");
    if (!Number.isFinite(years) || years <= 0 || years > 99 || Math.round(years * 10) / 10 !== years) throw new Error("耐用年數要大於 0、不超過 99，最多一位小數");
    return { category_id: r.category_id as string, years };
  });
  return { items, overwrite: body.overwrite === true };
}

/** 清冊區間參數（年限到期日起迄）。 */
export function parseRosterFilters(p: URLSearchParams): { from: string; to: string; storeId: string; status: "all" | "open" } {
  const from = (p.get("from") || "").trim();
  const to = (p.get("to") || "").trim();
  const storeId = (p.get("storeId") || "").trim();
  const status = (p.get("status") || "all").trim() || "all";
  if (from && !isIsoDate(from)) throw new Error("起日格式不正確");
  if (to && !isIsoDate(to)) throw new Error("迄日格式不正確");
  if (from && to && from > to) throw new Error("日期區間的起日不能晚於迄日");
  if (storeId && !isUuid(storeId)) throw new Error("門市格式不正確");
  if (status !== "all" && status !== "open") throw new Error("處理狀態不正確");
  return { from, to, storeId, status };
}

// ---------------------------------------------------------------- 清冊（Excel）
/** 清冊欄位（due7，固定順序）。不含任何金額欄位。 */
export const ROSTER_HEADERS = ["財編", "品號", "名稱", "品類", "使用單位", "保管人", "位置", "取得日", "耐用年數", "年限到期日", "剩餘天數", "狀態", "處理狀態"] as const;
export const UNSET_HEADERS = ["設備名稱", "設備卡號", "門市", "品類", "取得日", "耐用年數", "缺少"] as const;
export const ROSTER_SHEET = "到期清冊";
export const UNSET_SHEET = "未設年限";
/** 清冊與附表不得出現的欄位字樣（成本資訊另受 asset_cost.view 管制）。 */
export const ROSTER_FORBIDDEN_HEADER_PATTERN = /金額|價|費|amount|price|cost/i;

export const EQUIPMENT_STATUS_TEXT: Record<string, string> = {
  ACTIVE: "使用中", TEMPORARILY_STOPPED: "暫停使用", SPARE: "備品", IN_STOCK: "庫存中", RETIRED: "已退役", SCRAPPED: "已報廢",
};

/** 試算表會把 = + - @ 開頭的文字當公式；前面補單引號擋掉（數字不處理）。 */
export function safeCell(value: unknown, prefix = true): string | number {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return value;
  const s = String(value);
  return prefix && /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

type RosterRow = Record<string, any>;
/** prefix 預設 true（CSV 用）；xlsx 的字串儲存格本來就是純文字型別、不會被當公式，所以 xlsx 傳 false，避免字面上多出單引號。 */
export function rosterSheetRows(rows: RosterRow[], prefix = true): (string | number)[][] {
  return rows.map((r) => [
    r.property_no, r.part_code, r.name, r.category, r.use_unit, r.custodian, r.location, r.purchased_at, r.life_years === null || r.life_years === undefined ? "" : Number(r.life_years),
    r.life_due_date, r.days_left === null || r.days_left === undefined ? "" : Number(r.days_left),
    EQUIPMENT_STATUS_TEXT[r.status] || r.status || "", DUE_STATUS_LABELS[r.handled_status as DueStatus] || "待處理",
  ].map((c) => safeCell(c, prefix)));
}
export function unsetSheetRows(rows: RosterRow[], prefix = true): (string | number)[][] {
  return rows.map((r) => [
    r.name, r.asset_code, r.store_label, r.category, r.purchased_at, r.life_years === null || r.life_years === undefined ? "" : Number(r.life_years),
    LIFE_UNSET_LABELS[r.reason as LifeUnsetReason] || r.reason || "",
  ].map((c) => safeCell(c, prefix)));
}

/** 清冊也可輸出 CSV（同樣防公式注入，沿用盤點／庫存匯出的儲存格處理）。 */
export function rosterCsv(rows: RosterRow[]): string {
  const lines = [ROSTER_HEADERS.map((h) => csvCell(h)).join(",")];
  for (const r of rosterSheetRows(rows)) lines.push(r.map((c) => csvCell(c)).join(","));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

export const ROSTER_FILE_PREFIX = "到期清冊-";

/** 清冊檔名（台北今天）。 */
export function rosterFileName(now: Date = new Date()) {
  return `${ROSTER_FILE_PREFIX}${taipeiToday(now)}.xlsx`;
}

/** 今天起往後 n 天的日期（台北時間），給畫面預設的清冊區間用。 */
export function rosterDefaultTo(now: Date = new Date()) {
  return addDays(taipeiToday(now), DUE_HORIZON_DAYS);
}

// ---------------------------------------------------------------- 首頁三格（給首頁整合階段使用；E 組不碰首頁函式）
export const DUE_HOME_LABELS: Record<(typeof DUE_SOURCE_KEYS)[DueSource], string> = { due_contract: "合約到期", due_warranty: "保固到期", due_life: "年限到期" };
/** 首頁點進看板帶入的範圍：逾期加 30 天內。 */
export const DUE_HOME_RANGE = "within30" as const;

// ---------------------------------------------------------------- 品類預設耐用年數建議值（e3；使用者確認後才套用）
/** 建議年數（依常見品類）。fillOnly：只填空值就能套用；其餘（設施已有 3 年預設）屬覆蓋，要明確勾選「覆蓋已填的」。03、04、06 與 01 另由使用者決定，不在這裡。 */
export const LIFE_SUGGESTIONS: readonly { mgmt: string; code: string; years: number; note: string }[] = [
  { mgmt: "02", code: "TRAY", years: 3, note: "藥盤" },
  { mgmt: "02", code: "SPON", years: 3, note: "藥匙" },
  { mgmt: "02", code: "BOXS", years: 3, note: "收納盒" },
  { mgmt: "02", code: "BINS", years: 3, note: "垃圾桶" },
  { mgmt: "05", code: "ARCH", years: 5, note: "拱門" },
  { mgmt: "07", code: "SIGN", years: 5, note: "招牌" },
  { mgmt: "07", code: "AIRC", years: 8, note: "冷氣空調" },
  { mgmt: "07", code: "CNTR", years: 10, note: "櫃台貨架" },
  { mgmt: "07", code: "RENO", years: 5, note: "裝潢工程" },
];
export const lifeSuggestionFor = (mgmt: string, code: string) => LIFE_SUGGESTIONS.find((s) => s.mgmt === mgmt && s.code === code)?.years ?? null;
