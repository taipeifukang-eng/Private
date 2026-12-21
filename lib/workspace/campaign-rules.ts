/**
 * M5（W19 活動排程、P05 活動列表／特殊日期／活動設定）的純規則。
 * 伺服器（app/api/workspace/campaigns、monthly/tools）與 Vue 畫面共用，不碰資料庫與網路，可直接單元測試。
 * 規格：docs/vue-workspace/parity-plan/m5-spec.md（Q1-Q5、不需決策項目）。
 */

export type CampaignType = "promotion" | "inventory" | "opening";
export type CampaignPhase = "upcoming" | "ongoing" | "ended";

export type CampaignLike = {
  start_date: string;
  end_date: string;
  is_active?: boolean | null;
  campaign_type?: string | null;
};

/** 台灣日期 yyyy-mm-dd（活動日期都是台灣日曆日）。 */
export function taipeiToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Q2：列表狀態依日期顯示（含開始日、結束日當天都算進行中）。 */
export function campaignPhase(c: Pick<CampaignLike, "start_date" | "end_date">, today: string): CampaignPhase {
  if (today < c.start_date) return "upcoming";
  if (today > c.end_date) return "ended";
  return "ongoing";
}
export const CAMPAIGN_PHASE_LABEL: Record<CampaignPhase, string> = {
  upcoming: "未開始",
  ongoing: "進行中",
  ended: "已結束",
};

/** 促銷類統一顯示「促銷（母親節／周年慶等）」，純文字。 */
export function campaignTypeLabel(type: string | null | undefined): string {
  if (type === "inventory") return "盤點活動";
  if (type === "opening") return "開幕活動";
  return "促銷（母親節／周年慶等）";
}

/** 停用旗標：null 視為啟用（舊版建立的活動一律 is_active=true）。 */
export const campaignIsActive = (c: Pick<CampaignLike, "is_active">) => c.is_active !== false;

/**
 * Q2：停用的活動對督導／店長／活動檢視／門市端一律隱藏；
 * 活動列表（管理頁）只對有「活動編輯或發布」權限者仍顯示並標「停用」。
 */
export const CAMPAIGN_INACTIVE_VISIBLE_CODES = [
  "activity.campaign.edit",
  "activity.manage",
  "activity.store_detail.edit",
  "activity.equipment_trip.edit",
  "activity.checklist.edit",
  "activity.marketing.publish",
  "activity.merchandise.publish",
] as const;
export const campaignVisibleInList = (c: Pick<CampaignLike, "is_active">, canSeeInactive: boolean) =>
  campaignIsActive(c) || canSeeInactive;
export const campaignVisibleInView = (c: Pick<CampaignLike, "is_active">) => campaignIsActive(c);

/** 「活動規劃／排程」入口：持有活動編輯或發布權限者（含車次、Check List、行銷、商品）；純檢視者改走活動檢視。 */
export function canEnterSchedule(p: {
  permissions?: Record<string, boolean> | null;
  marketing?: boolean;
  merchandise?: boolean;
}): boolean {
  const x = p.permissions || {};
  return !!(x.schedules || x.details || x.trips || x.checklist || p.marketing || p.merchandise);
}

/** 盤點類活動只有排程、門市細節、預覽表三個分頁；促銷類七個分頁。 */
export const CAMPAIGN_SECTIONS: [string, string][] = [
  ["schedule", "活動排程"],
  ["stores", "門市細節／人力"],
  ["preview", "規劃預覽"],
  ["trips", "設備車次"],
  ["checklist", "工作清單"],
  ["marketing", "行銷部"],
  ["merchandise", "商品部"],
];
export const INVENTORY_SECTION_KEYS = ["schedule", "stores", "preview"];
export function campaignSections(type: string | null | undefined): [string, string][] {
  return type === "inventory" ? CAMPAIGN_SECTIONS.filter(([k]) => INVENTORY_SECTION_KEYS.includes(k)) : CAMPAIGN_SECTIONS;
}

// ---------------------------------------------------------------------------
// Q3 刪除確認
// ---------------------------------------------------------------------------
export const CAMPAIGN_DELETE_TABLES: { key: string; label: string; table: string }[] = [
  { key: "schedules", label: "門市排程", table: "campaign_schedules" },
  { key: "details", label: "門市細節", table: "campaign_store_details" },
  { key: "ownStaff", label: "本店活動人員", table: "campaign_store_own_staff" },
  { key: "requests", label: "支援需求", table: "campaign_support_requests" },
  { key: "supportStaff", label: "支援人員指派", table: "campaign_support_staff" },
  { key: "headcount", label: "人力預估", table: "campaign_store_headcount" },
  { key: "trips", label: "設備車次", table: "campaign_equipment_trips" },
  { key: "checklist", label: "Check List 項目", table: "campaign_checklist_items" },
  { key: "completions", label: "Check List 店長勾選紀錄", table: "campaign_checklist_completions" },
  { key: "departments", label: "行銷與商品內容", table: "campaign_department_publish" },
];
/** 輸入的名稱必須與活動名稱完全相同（只忽略前後空白）。 */
export const deleteNameMatches = (input: string, name: string) => !!name && input.trim() === name.trim();
export const deleteTotal = (counts: { count: number }[]) => counts.reduce((sum, c) => sum + (c.count || 0), 0);

// ---------------------------------------------------------------------------
// Q4 改期：期間外的排程
// ---------------------------------------------------------------------------
export function schedulesOutsideRange<T extends { activity_date: string; activity_dates?: string[] | null }>(rows: T[], start: string, end: string): T[] {
  return rows.filter((r) => scheduleDates(r).some((d) => d < start || d > end));
}

// ---------------------------------------------------------------------------
// Q5 誤操作提醒
// ---------------------------------------------------------------------------
export const WEEKDAY_NAMES = ["", "一", "二", "三", "四", "五", "六", "日"];
/** 1=週一 … 7=週日。 */
export function isoWeekday(date: string): number {
  return new Date(date.slice(0, 10) + "T00:00:00Z").getUTCDay() || 7;
}
export const weekdayLabel = (date: string) => "週" + WEEKDAY_NAMES[isoWeekday(date)];

export type EventLike = { event_date: string; description?: string | null; event_type?: string | null; is_blocked?: boolean | null };
export type SettingLike = { store_id: string; allowed_days?: number[] | null; forbidden_days?: number[] | null };

/** Q5b：手動把門市排到禁止日或門市限制的星期時的警告（仍允許）。 */
export function manualScheduleWarnings(input: { date: string; storeId: string; events: EventLike[]; settings: SettingLike[] }): string[] {
  const out: string[] = [];
  const date = input.date.slice(0, 10);
  const blocked = input.events.find((e) => e.event_date.slice(0, 10) === date && e.is_blocked);
  if (blocked) out.push(`${date} 是禁止排程日（${blocked.description || "特殊日期"}）`);
  const rule = input.settings.find((s) => s.store_id === input.storeId);
  const day = isoWeekday(date);
  if (rule?.forbidden_days?.includes(day)) out.push(`此門市設定不排在週${WEEKDAY_NAMES[day]}`);
  else if (rule?.allowed_days?.length && !rule.allowed_days.includes(day))
    out.push(`此門市只能排在週${rule.allowed_days.slice().sort().map((d) => WEEKDAY_NAMES[d]).join("、")}，${date} 是週${WEEKDAY_NAMES[day]}`);
  return out;
}

export const EVENT_TYPE_LABEL: Record<string, string> = { holiday: "國定假日", company_event: "公司活動", other: "其他" };
export const describeEvent = (e: EventLike) =>
  `${e.event_date.slice(0, 10)}（${weekdayLabel(e.event_date)}）${EVENT_TYPE_LABEL[e.event_type || ""] || "其他"}・${e.description || "無說明"}・${e.is_blocked ? "禁止自動排程" : "允許排程"}`;

/** Q5a：同一天已有特殊日期時，回傳會被覆蓋的原內容（內容完全相同則不需提醒）。 */
export function eventOverwrite(existing: EventLike[], draft: EventLike): EventLike | null {
  const old = existing.find((e) => e.event_date.slice(0, 10) === draft.event_date.slice(0, 10));
  if (!old) return null;
  const same =
    (old.description || "") === (draft.description || "") &&
    (old.event_type || "") === (draft.event_type || "") &&
    !!old.is_blocked === !!draft.is_blocked;
  return same ? null : old;
}

/** Q5c：已發布給哪些對象（有任何一個就要提示「儲存後立即生效」）。 */
export function publishedAudiences(c: {
  published_to_supervisors?: boolean | null;
  published_to_store_managers?: boolean | null;
  published_to_inventory_team?: boolean | null;
}): string[] {
  const out: string[] = [];
  if (c.published_to_supervisors) out.push("督導");
  if (c.published_to_store_managers) out.push("店長");
  if (c.published_to_inventory_team) out.push("盤點組人員");
  return out;
}

// ---------------------------------------------------------------------------
// 月曆、督導區顏色、特殊日期分組（舊版 schedule/[id]/page.tsx 補回）
// ---------------------------------------------------------------------------
/** 月曆週一為首：該月第一天前面要補幾個空格。 */
export const mondayFirstBlanks = (firstDate: string) => ((new Date(firstDate.slice(0, 10) + "T00:00:00Z").getUTCDay() + 6) % 7);
export const MONDAY_FIRST_HEADERS = ["一", "二", "三", "四", "五", "六", "日"];

export type SupervisorColor = { bg: string; border: string; text: string; name: string };
// 與舊版 AVAILABLE_COLORS 相同的 12 色（舊版用 Tailwind 色名，這裡換成對應色碼）。
export const SUPERVISOR_COLORS: SupervisorColor[] = [
  { bg: "#bfdbfe", border: "#60a5fa", text: "#1e3a8a", name: "藍色" },
  { bg: "#a7f3d0", border: "#34d399", text: "#064e3b", name: "翠綠" },
  { bg: "#e9d5ff", border: "#c084fc", text: "#581c87", name: "紫色" },
  { bg: "#fde68a", border: "#fbbf24", text: "#78350f", name: "琥珀" },
  { bg: "#fbcfe8", border: "#f472b6", text: "#831843", name: "粉紅" },
  { bg: "#a5f3fc", border: "#22d3ee", text: "#164e63", name: "青色" },
  { bg: "#fecdd3", border: "#fb7185", text: "#881337", name: "玫瑰" },
  { bg: "#d9f99d", border: "#a3e635", text: "#365314", name: "萊姆" },
  { bg: "#c7d2fe", border: "#818cf8", text: "#312e81", name: "靛藍" },
  { bg: "#fed7aa", border: "#fb923c", text: "#7c2d12", name: "橙色" },
  { bg: "#99f6e4", border: "#2dd4bf", text: "#134e4a", name: "藍綠" },
  { bg: "#f5d0fe", border: "#e879f9", text: "#701a75", name: "紫紅" },
];
export const DEFAULT_SUPERVISOR_COLOR: SupervisorColor = { bg: "#f3f4f6", border: "#d1d5db", text: "#111827", name: "灰色" };
/** 與舊版相同：督導 ID 排序後依序固定分配顏色（循環使用）。 */
export function buildSupervisorColorMap(stores: { supervisor_id?: string | null }[]): Record<string, SupervisorColor> {
  const ids = Array.from(new Set(stores.map((s) => s.supervisor_id).filter(Boolean) as string[])).sort();
  const map: Record<string, SupervisorColor> = {};
  ids.forEach((id, i) => (map[id] = SUPERVISOR_COLORS[i % SUPERVISOR_COLORS.length]));
  return map;
}
export const supervisorColor = (map: Record<string, SupervisorColor>, id?: string | null) =>
  (id && map[id]) || DEFAULT_SUPERVISOR_COLOR;

/** 特殊日期依月份分組（月份新到舊或舊到新由 asc 決定，預設由舊到新）。 */
export function groupEventsByMonth<T extends { event_date: string }>(events: T[], asc = true): { month: string; rows: T[] }[] {
  const sorted = events.slice().sort((a, b) => (a.event_date < b.event_date ? -1 : a.event_date > b.event_date ? 1 : 0));
  if (!asc) sorted.reverse();
  const groups: { month: string; rows: T[] }[] = [];
  for (const e of sorted) {
    const month = e.event_date.slice(0, 7);
    const last = groups[groups.length - 1];
    if (last && last.month === month) last.rows.push(e);
    else groups.push({ month, rows: [e] });
  }
  return groups;
}

/** 允許與禁止星期重疊：永遠排不進去，不給存。回傳重疊的星期（1-7）。 */
export const overlappingDays = (allowed: number[], forbidden: number[]) => allowed.filter((d) => forbidden.includes(d));

// ---------------------------------------------------------------------------
// 行銷部圖片：最多 8 張、單張 5MB、拖曳排序
// ---------------------------------------------------------------------------
export const MAX_MARKETING_IMAGES = 8;
export const MAX_MARKETING_IMAGE_BYTES = 5 * 1024 * 1024;
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list.slice();
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
/** 圖片的名稱、路徑、網址是三個對齊的陣列，排序時一起移動。 */
export function reorderMarketingImages<T extends { marketing_image_names: string[]; marketing_image_paths: string[]; marketing_image_urls: string[] }>(
  form: T,
  from: number,
  to: number,
): T {
  return {
    ...form,
    marketing_image_names: moveItem(form.marketing_image_names, from, to),
    marketing_image_paths: moveItem(form.marketing_image_paths, from, to),
    marketing_image_urls: moveItem(form.marketing_image_urls, from, to),
  };
}
export function marketingUploadError(currentCount: number, files: { size: number; type: string }[]): string | null {
  if (!files.length) return null;
  if (files.some((f) => !["image/png", "image/jpeg", "image/webp"].includes(f.type))) return "請選擇 PNG、JPEG 或 WebP 圖片";
  if (files.some((f) => f.size > MAX_MARKETING_IMAGE_BYTES)) return "每張圖片須小於 5MB";
  if (currentCount + files.length > MAX_MARKETING_IMAGES) return `行銷圖片最多 ${MAX_MARKETING_IMAGES} 張，目前已有 ${currentCount} 張`;
  return null;
}

// ---------------------------------------------------------------------------
// Q1：新舊寫入權限（預覽 SQL 與測試用）
// ---------------------------------------------------------------------------
/** 舊版 POST/PUT/DELETE 的第一關：profiles.role 必須是 admin 或 manager（否則回 403 權限不足）。 */
export const legacyCampaignWriteAllowed = (profileRole: string | null | undefined) => profileRole === "admin" || profileRole === "manager";
/**
 * 舊版實際能不能寫：除了上面的 profiles.role，資料庫 RLS（p1h_campaigns_write）還要求 has_permission
 * 'activity.manage' 或 'activity.campaign.edit'，沒有就是 500。兩關都過才寫得進去。
 */
export const legacyCampaignEffectiveWrite = (profileRole: string | null | undefined, hasWritePermission: boolean) =>
  legacyCampaignWriteAllowed(profileRole) && hasWritePermission;
/** 新版：只看角色權限（管理員後備由 server 的 has 處理）。 */
export const nativeCampaignWriteAllowed = (has: (...codes: string[]) => boolean) => has("activity.campaign.edit", "activity.manage");

// ---------------------------------------------------------------------------
// 開幕活動多天排程（2026-12-16 規格 S1～S10）
// campaign_schedules 仍是一間門市一筆；activity_dates 為日期清單，activity_date 永遠等於最早日。
// ---------------------------------------------------------------------------
export const OPENING_MAX_DAYS = 7;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 只有開幕可以多天；促銷、盤點維持一天。 */
export const maxDaysForType = (type: string | null | undefined) => (type === "opening" ? OPENING_MAX_DAYS : 1);
export const isOpening = (type: string | null | undefined) => type === "opening";
/** 是否真的是多天排程（日期清單超過 1 天）。 */
export const isMultiDay = (dates: string[] | null | undefined) => (dates?.length || 0) > 1;

const isRealDate = (d: string) => {
  if (!DATE_RE.test(d)) return false;
  const t = new Date(d + "T00:00:00Z");
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};
/** 排序、去重、截成 yyyy-mm-dd；格式不合的日期一律丟掉（驗證請用 validateActivityDates）。 */
export function normalizeActivityDates(input: (string | null | undefined)[] | null | undefined): string[] {
  const set = new Set<string>();
  for (const v of input || []) {
    const d = String(v ?? "").slice(0, 10);
    if (isRealDate(d)) set.add(d);
  }
  return Array.from(set).sort();
}
/** 驗證日期清單：1～N 天（N 依活動類型）、每筆都是有效日期。回傳錯誤訊息或 null。 */
export function validateActivityDates(input: (string | null | undefined)[] | null | undefined, type: string | null | undefined): string | null {
  const raw = (input || []).map((v) => String(v ?? "").slice(0, 10));
  if (!raw.length) return "請至少選擇 1 天活動日期";
  if (raw.some((d) => !isRealDate(d))) return "活動日期格式不正確";
  const n = normalizeActivityDates(raw).length;
  const max = maxDaysForType(type);
  if (n > max) return max === 1 ? "只有開幕活動可以排多天，促銷與盤點活動一間門市只能一天" : `開幕活動最多 ${max} 天`;
  return null;
}
/** 取得一筆排程的日期清單（沒有 activity_dates 的舊資料退回單一 activity_date），已排序去重。 */
export function scheduleDates(row: { activity_date?: string | null; activity_dates?: string[] | null }): string[] {
  const list = row.activity_dates?.length ? row.activity_dates : row.activity_date ? [row.activity_date] : [];
  return normalizeActivityDates(list);
}
/** 「開幕 第 n／N 天」；單天活動回傳空字串（不加註）。 */
export function dayLabel(dates: string[], date: string, type: string | null | undefined = "opening"): string {
  const list = normalizeActivityDates(dates);
  const i = list.indexOf(date.slice(0, 10));
  if (i < 0 || list.length < 2) return "";
  return `${campaignTypeShort(type)} 第 ${i + 1}／${list.length} 天`;
}
const campaignTypeShort = (type: string | null | undefined) => (type === "inventory" ? "盤點" : type === "opening" ? "開幕" : "促銷");

export function addDays(date: string, n: number): string {
  const t = new Date(date.slice(0, 10) + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
/** 新增開幕門市時的預設：起日＋隔天，連續 2 天。 */
export const defaultOpeningDates = (start: string): string[] => [start.slice(0, 10), addDays(start, 1)];
/** 調整天數（1～7）：減少時保留最前面的日期；增加時接在最後一天後面。 */
export function resizeOpeningDates(dates: string[], count: number): string[] {
  const n = Math.min(OPENING_MAX_DAYS, Math.max(1, Math.floor(count)));
  const list = normalizeActivityDates(dates);
  if (!list.length) return [];
  while (list.length < n) list.push(addDays(list[list.length - 1], 1));
  return list.slice(0, n);
}
/** 日期清單顯示：連續日期用「1/9～1/10」，其他用「、」；完整年份請由呼叫端決定。 */
export function formatDateList(dates: string[]): string {
  const list = normalizeActivityDates(dates);
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return list.map(md).join("、");
}

export type OpeningWarningInput = {
  storeId: string;
  dates: string[];
  /** 本活動目前所有排程（含要檢查的這間；會自動排除自己）。 */
  rows: { store_id: string; activity_date?: string | null; activity_dates?: string[] | null }[];
  /** store_id → 督導 id。 */
  supervisorByStore: Record<string, string | null | undefined>;
  storeName?: (storeId: string) => string;
  events: EventLike[];
  campaign: { start_date: string; end_date: string };
  /** 其他活動同督導同天已有的門市（選用，伺服器查得到才傳）。 */
  otherCampaignRows?: { store_id: string; campaign_name?: string; activity_dates: string[] }[];
};
/** S6：開幕手動排程只提醒、不阻擋。(a) 同督導同天已有其他門市 (b) 碰到禁止日 (c) 超出活動期間。 */
export function openingScheduleWarnings(input: OpeningWarningInput): string[] {
  const out: string[] = [];
  const dates = normalizeActivityDates(input.dates);
  const sup = input.supervisorByStore[input.storeId];
  const name = input.storeName || ((id: string) => id);
  if (sup) {
    for (const d of dates) {
      const same = input.rows.filter((r) => r.store_id !== input.storeId && input.supervisorByStore[r.store_id] === sup && scheduleDates(r).includes(d));
      if (same.length) out.push(`${d} 同督導已有其他門市活動：${same.map((r) => name(r.store_id)).join("、")}`);
      const other = (input.otherCampaignRows || []).filter((r) => r.store_id !== input.storeId && input.supervisorByStore[r.store_id] === sup && r.activity_dates.includes(d));
      if (other.length) out.push(`${d} 同督導在其他活動也有門市：${other.map((r) => `${name(r.store_id)}${r.campaign_name ? `（${r.campaign_name}）` : ""}`).join("、")}`);
    }
  }
  for (const d of dates) {
    const blocked = input.events.find((e) => e.event_date.slice(0, 10) === d && e.is_blocked);
    if (blocked) out.push(`${d} 是禁止排程日（${blocked.description || "特殊日期"}）`);
  }
  const outside = dates.filter((d) => d < input.campaign.start_date || d > input.campaign.end_date);
  if (outside.length) out.push(`${outside.join("、")} 超出活動期間（${input.campaign.start_date}～${input.campaign.end_date}），仍可儲存`);
  return out;
}

// ---------------------------------------------------------------------------
// 支援人員分天（S10）
// ---------------------------------------------------------------------------
/** 支援日必須是前往門市排程日期的子集、至少 1 天。 */
export function supportDatesSubset(supportDates: string[] | null | undefined, scheduleDatesList: string[]): boolean {
  const sup = normalizeActivityDates(supportDates);
  if (!sup.length || sup.length !== (supportDates || []).length) return false;
  const sched = new Set(scheduleDatesList.map((d) => d.slice(0, 10)));
  return sup.every((d) => sched.has(d));
}
/** 預設全選：回傳該門市排程的全部日期。 */
export const defaultSupportDates = (scheduleDatesList: string[]) => normalizeActivityDates(scheduleDatesList);

export type SupportAssignment = { employee_code: string; employee_name?: string | null; requesting_store_id: string; support_request_id?: string | null; dates: string[] };
export type SupportConflict = { employee_code: string; employee_name: string; date: string; store_id: string };
/**
 * 同一人同一天不能在兩間門市：把「要儲存的指派」與「其他支援需求已有的指派」逐日比對。
 * 同一前往門市（requesting_store_id 相同）不算衝突。員編比對忽略大小寫與前後空白。
 */
export function supportConflicts(mine: SupportAssignment[], others: SupportAssignment[]): SupportConflict[] {
  const key = (c: string) => c.trim().toUpperCase();
  const out: SupportConflict[] = [];
  const seen = new Set<string>();
  for (const m of mine) {
    for (const o of others) {
      if (key(m.employee_code) !== key(o.employee_code) || m.requesting_store_id === o.requesting_store_id) continue;
      for (const d of normalizeActivityDates(m.dates)) {
        if (!o.dates.includes(d)) continue;
        const k = `${key(m.employee_code)}|${d}|${o.requesting_store_id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ employee_code: m.employee_code, employee_name: m.employee_name || o.employee_name || "", date: d, store_id: o.requesting_store_id });
      }
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.employee_code.localeCompare(b.employee_code)));
}

// ===== 舊版整批儲存（PUT）規劃：不再「先刪全部再插入」，改成逐間門市就地更新 =====
// 好處：舊版畫面只送 activity_date 時，開幕多天門市由資料庫觸發器整組平移（支援人員的支援日一起平移）；
// 日期沒變就完全不動，不會把多天壓成單日，也不會洗掉支援人員分天。
export type LegacyScheduleRow = { store_id: string; activity_date?: string | null; activity_dates?: string[] | null };
export type ExistingScheduleRow = { store_id: string; activity_date: string; activity_dates?: string[] | null };
export type LegacyScheduleUpdate = { store_id: string; activity_date: string; activity_dates?: string[] };
export function planLegacyScheduleSync(existing: ExistingScheduleRow[], incoming: LegacyScheduleRow[]) {
  const have = new Map(existing.map((e) => [e.store_id, e]));
  const want = new Set(incoming.map((r) => r.store_id));
  const deleteStoreIds = existing.filter((e) => !want.has(e.store_id)).map((e) => e.store_id);
  const inserts: LegacyScheduleUpdate[] = [];
  const updates: LegacyScheduleUpdate[] = [];
  for (const r of incoming) {
    const hasList = Array.isArray(r.activity_dates) && r.activity_dates.length > 0;
    const list = hasList ? normalizeActivityDates(r.activity_dates) : null;
    const date = list?.length ? list[0] : (r.activity_date as string);
    const row: LegacyScheduleUpdate = { store_id: r.store_id, activity_date: date, ...(list?.length ? { activity_dates: list } : {}) };
    const old = have.get(r.store_id);
    if (!old) { inserts.push(row); continue; }
    // 沒帶日期清單且最早日沒變：完全不動
    if (!list?.length && old.activity_date === date) continue;
    // 沒帶日期清單、最早日有變：只送 activity_date，交給資料庫觸發器整組平移
    updates.push(row);
  }
  return { deleteStoreIds, inserts, updates };
}

// ---------------------------------------------------------------------------
// 開幕活動後續（2026-12-17）：跨活動衝突提醒（F1）與縮減日期前確認（F3）。只提醒、不阻擋。
// ---------------------------------------------------------------------------
/** 支援日：有 support_dates 用它；舊資料沒有就用該門市排程日期。 */
export function effectiveSupportDates(row: { support_dates?: string[] | null }, fallbackScheduleDates: string[] | null | undefined): string[] {
  const own = normalizeActivityDates(row.support_dates);
  return own.length ? own : normalizeActivityDates(fallbackScheduleDates);
}

/** 伺服器回給前端的跨活動資料（一人一天一列，只含提醒需要的最少欄位）。 */
export type CrossAssignment = {
  employee_code: string;
  date: string;
  /** support＝其他啟用中活動的支援人員；own＝本活動某門市的本店人員。 */
  kind: "support" | "own";
  campaign_name: string;
  store_code?: string | null;
  store_name?: string | null;
};
export type CrossSupportWarning = {
  employee_code: string;
  employee_name: string;
  date: string;
  kind: "support" | "own";
  campaign_name: string;
  store_label: string;
  message: string;
};
/**
 * F1(b)：支援人員指派時，同一員工同一天若已在其他啟用中活動被指派支援，或是本活動某門市的本店人員，就提醒。
 * 員編比對忽略大小寫與前後空白。只提醒，仍可儲存；本活動內「同人同天支援兩間店」另由 supportConflicts 與伺服器擋下。
 */
export function crossSupportWarnings(
  mine: { employee_code: string; employee_name?: string | null; support_dates?: string[] | null }[],
  others: CrossAssignment[],
): CrossSupportWarning[] {
  const key = (c: string) => String(c || "").trim().toUpperCase();
  const out: CrossSupportWarning[] = [];
  const seen = new Set<string>();
  for (const m of mine) {
    const days = normalizeActivityDates(m.support_dates);
    for (const o of others) {
      if (key(o.employee_code) !== key(m.employee_code)) continue;
      const d = String(o.date).slice(0, 10);
      if (!days.includes(d)) continue;
      const store = [o.store_code, o.store_name].filter(Boolean).join(" ") || "其他門市";
      const k = `${key(m.employee_code)}|${d}|${o.kind}|${o.campaign_name}|${store}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const who = `${m.employee_code} ${m.employee_name || ""}`.trim();
      const message =
        o.kind === "own"
          ? `${who} 在 ${d} 是本活動 ${store} 的本店人員，同一天又被指派支援。`
          : `${who} 在 ${d} 已在「${o.campaign_name}」被指派支援 ${store}。`;
      out.push({ employee_code: m.employee_code, employee_name: m.employee_name || "", date: d, kind: o.kind, campaign_name: o.campaign_name, store_label: store, message });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.employee_code.localeCompare(b.employee_code)));
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
const sameDates = (a: string[], b: string[]) => a.length === b.length && a.every((d, i) => d === b[i]);
/** 整組平移：天數相同、最早日不同、每一天位移都相同（與 trg_campaign_schedules_trim_support 相同判斷）。 */
export function isWholeShift(oldDates: string[], newDates: string[]): boolean {
  const o = normalizeActivityDates(oldDates);
  const n = normalizeActivityDates(newDates);
  if (!o.length || o.length !== n.length || n[0] === o[0]) return false;
  const delta = daysBetween(o[0], n[0]);
  return n.every((d, i) => daysBetween(o[i], d) === delta);
}
export type SupportTrimResult = { kind: "same" | "removed" | "trimmed"; dates: string[]; lost: string[] };
/**
 * 模擬資料庫觸發器 trg_campaign_schedules_trim_support 對「一位支援人員」的處理（排程日期由 oldDates 改成 newDates）：
 * 1) 整組平移：支援日（必須是舊日期子集）跟著平移同樣天數，人不會消失；
 * 2) 支援日是空值或等於舊的全部日期：改成新的全部日期（不算少）；
 * 3) 與新日期完全沒有交集：整筆移除；
 * 4) 其餘取交集，少掉的天數放在 lost。
 */
export function simulateSupportTrim(oldDates: string[], newDates: string[], supportDates: string[] | null | undefined): SupportTrimResult {
  const o = normalizeActivityDates(oldDates);
  const n = normalizeActivityDates(newDates);
  const original = supportDates == null ? null : normalizeActivityDates(supportDates);
  if (sameDates(o, n)) return { kind: "same", dates: original ?? n, lost: [] };
  let cur = original;
  if (isWholeShift(o, n) && cur && cur.every((d) => o.includes(d))) {
    const delta = daysBetween(o[0], n[0]);
    cur = normalizeActivityDates(cur.map((d) => addDays(d, delta)));
  }
  if (cur == null || sameDates(cur, o)) return { kind: "same", dates: n, lost: [] };
  if (!cur.some((d) => n.includes(d))) return { kind: "removed", dates: [], lost: cur };
  const kept = cur.filter((d) => n.includes(d));
  const lost = cur.filter((d) => !n.includes(d));
  return { kind: lost.length ? "trimmed" : "same", dates: kept, lost };
}

export type ShrinkSupportRow = { employee_code: string; employee_name?: string | null; requesting_store_id: string; support_dates?: string[] | null };
export type ScheduleShrinkImpact = {
  store_id: string;
  removed: { employee_code: string; employee_name: string; dates: string[] }[];
  trimmed: { employee_code: string; employee_name: string; lost: string[]; kept: string[] }[];
};
/**
 * F3：儲存排程前，列出每間門市因日期刪減而受影響的支援人員（整筆移除、少掉哪幾天）。
 * 只看「舊排程與新排程都有」的門市；新增或刪除整間門市不在此範圍。沒有受影響人員的門市不會出現在結果中。
 */
export function planScheduleShrinkImpact(
  oldRows: { store_id: string; activity_date?: string | null; activity_dates?: string[] | null }[],
  newRows: { store_id: string; activity_date?: string | null; activity_dates?: string[] | null }[],
  support: ShrinkSupportRow[],
): ScheduleShrinkImpact[] {
  const before = new Map(oldRows.map((r) => [r.store_id, scheduleDates(r)]));
  const out: ScheduleShrinkImpact[] = [];
  for (const r of newRows) {
    const o = before.get(r.store_id);
    if (!o) continue;
    const n = scheduleDates(r);
    if (sameDates(o, n)) continue;
    const impact: ScheduleShrinkImpact = { store_id: r.store_id, removed: [], trimmed: [] };
    for (const s of support) {
      if (s.requesting_store_id !== r.store_id) continue;
      const res = simulateSupportTrim(o, n, s.support_dates);
      const name = s.employee_name || "";
      if (res.kind === "removed") impact.removed.push({ employee_code: s.employee_code, employee_name: name, dates: res.lost });
      else if (res.kind === "trimmed") impact.trimmed.push({ employee_code: s.employee_code, employee_name: name, lost: res.lost, kept: res.dates });
    }
    if (impact.removed.length || impact.trimmed.length) out.push(impact);
  }
  return out;
}
