// 盤點輪盤畫面專用的純邏輯（沒有 I/O、不讀系統時間），測試在 tests/unit/IR01/view.test.ts。
import { hasRotationAccess, rotationCaps } from "../../../../lib/workspace/inventory-rotation/access";
import { addDays } from "../../../../lib/workspace/inventory-rotation/dates";
import type {
  CoverageKpi,
  KpiItem,
  RotationAssignment,
  RotationCaps,
  RotationMember,
  RotationSession,
  RotationStore,
  RotationStoreMap,
  RotationStoreProgress,
  RotationSupportDay,
  RotationTarget,
  WeekKpi,
  WeekRange,
} from "../../../../lib/workspace/inventory-rotation/types";

/** 原本「盤點管理」兩個分頁認得的權限。 */
export const ANALYSIS_CODES = [
  "inventory.manage",
  "inventory.inventory.access",
  "inventory.inventory.view",
  "inventory.result_analysis.view_own",
];

/** 盤點頁要顯示哪些分頁：rotationOnly＝只有輪盤權限，預設開輪盤分頁且不讀取盤點分析。 */
export function pageAccess(permissions: readonly string[], isAdmin: boolean) {
  const set = new Set(permissions);
  const rotation = hasRotationAccess(rotationCaps(set));
  return { rotation, rotationOnly: rotation && !isAdmin && !ANALYSIS_CODES.some((c) => set.has(c)) };
}

export type SubTab = "calendar" | "stores" | "kpi" | "support" | "settings";
export function subTabs(caps: RotationCaps): { key: SubTab; label: string }[] {
  const all: [SubTab, string, boolean][] = [
    ["calendar", "行事曆", caps.plan || caps.import || caps.manage],
    ["stores", "門市進度", caps.plan || caps.import || caps.manage],
    ["kpi", "KPI", caps.kpiOwn || caps.manage],
    ["support", "支援日", caps.kpiOwn || caps.manage],
    ["settings", "設定", caps.manage],
  ];
  return all.filter((t) => t[2]).map(([key, label]) => ({ key, label }));
}

export const weekdayText = (day: string) => "日一二三四五六"[new Date(`${day}T00:00:00Z`).getUTCDay()];
export const shortDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8))}`;

export const SESSION_STATUS_TEXT: Record<RotationSession["status"], string> = {
  planned: "已排定",
  counted: "已盤點",
  cancelled: "已取消",
  missed: "未執行",
};
export const SUPPORT_STATUS_TEXT: Record<RotationSupportDay["status"], string> = {
  pending: "待核可",
  approved: "已核可",
  rejected: "已退回",
  cancelled: "已取消",
};
export const SUPPORT_REASON_TEXT: Record<string, string> = {
  work: "支援其他工作",
  activity: "活動",
  leave: "請假",
  disaster: "天災",
  other: "其他",
};
export const KPI_LABEL: Record<KpiItem["key"], string> = {
  outing_days: "出盤日",
  sessions: "場次",
  two_store_rate: "兩間達成率",
  daily_items: "每日品項",
  close_time: "結案時效",
};
const KPI_UNIT: Record<KpiItem["key"], string> = {
  outing_days: " 天",
  sessions: " 場",
  two_store_rate: "%",
  daily_items: " 項",
  close_time: " 個工作天",
};
export function kpiValue(key: KpiItem["key"], value: number | null): string {
  return value === null ? "—" : `${value}${KPI_UNIT[key]}`;
}
/** 狀態一律用文字表達，不只靠顏色。 */
export function kpiStatusText(item: KpiItem, applicable: boolean, inProgress: boolean): string {
  if (item.actual === null) return "尚無資料";
  if (!applicable) return "大盤月不計";
  if (item.status === "none") return "不判定";
  if (item.status === "met") return inProgress ? "目前達標" : "達標";
  if (item.status === "min") return inProgress ? "目前達最低標準" : "達最低標準";
  return inProgress ? "目前未達標" : "未達標";
}

const COVERAGE_TEXT: Record<CoverageKpi["status"], string> = { met: "達目標", min: "達最低標準", unmet: "落後", none: "尚無資料" };
/** 門市完成率的狀態文字；完成率是目前的數字，所以只有看本月才判斷是否達標。 */
export function coverageText(c: CoverageKpi, month: string, today: string): string {
  if (c.unsynced) return `尚無法判斷：${c.unsynced} 間門市還沒同步過庫存`;
  if (c.pct === null) return "尚無資料";
  if (month !== today.slice(0, 7)) return "這是目前的完成率；只有查看本月時才判斷是否達標";
  return c.minPct === null ? "本月沒有里程碑" : `${COVERAGE_TEXT[c.status]}（本月最低 ${c.minPct}%、目標 ${c.goalPct}%）`;
}

const isActiveSession = (s: RotationSession) => s.status === "planned" || s.status === "counted";

/** 當天需求間數；已核可半天（或全天）支援時為 1。 */
export function requiredStores(day: string, userId: string, storesPerDay: number, support: readonly RotationSupportDay[]): number {
  return support.some((d) => d.userId === userId && d.day === day && d.status === "approved") ? 1 : storesPerDay;
}
/** 有排但間數不足、且還能再排（今天以後）時提示。 */
export function needMoreStores(day: string, today: string, sessions: readonly RotationSession[], required: number): boolean {
  if (day < today) return false;
  const n = new Set(sessions.filter((s) => s.planDate === day && isActiveSession(s)).map((s) => s.storeId)).size;
  return n > 0 && n < required;
}

export function sessionActions(s: RotationSession, today: string, caps: RotationCaps, meId: string) {
  const own = caps.manage || s.userId === meId;
  const plan = own && (caps.plan || caps.manage) && s.status === "planned";
  const due = isActiveSession(s) && s.planDate <= today;
  return {
    slots: plan,
    import: own && caps.import && due,
    summary: own && s.importVersion !== null,
    move: plan,
    cancel: plan,
    // 人工登錄只剩主管補登舊資料用；匯入過的場次不可再人工登錄
    result: caps.manage && due && s.source !== "import",
    // 匯錯場次的復原：作廢後場次回到排定中
    void: caps.manage && s.status === "counted" && s.source === "import",
    closing: caps.manage && isActiveSession(s),
  };
}
/** 當天或過去的排程改期、取消要填原因，且原場會記為未執行。 */
export const isFrozen = (s: RotationSession, today: string) => s.planDate <= today;

/** 台北時間的「日期＋時:分」→ API 用的時間字串；沒填回 null。 */
export const toTimestamp = (day: string, time: string) => (time ? `${day}T${time}:00+08:00` : null);
export function taipeiTime(value: string | null): string {
  if (!value) return "";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
}

export type ResultForm = { orderNo: string; totalItems: number | string; validItems: number | string };
export function resultError(f: ResultForm): string {
  if (!f.orderNo.trim()) return "請填寫盤點單號";
  const total = f.totalItems === "" ? NaN : Number(f.totalItems);
  const valid = f.validItems === "" ? NaN : Number(f.validItems);
  if (!Number.isInteger(total) || total < 0) return "總項數必須是 0 以上的整數";
  if (!Number.isInteger(valid) || valid < 0) return "有效項數必須是 0 以上的整數";
  if (valid > total) return "有效項數不可大於總項數";
  return "";
}

export function filterStores(stores: readonly RotationStore[], query: string): RotationStore[] {
  const q = query.trim().toLowerCase();
  return q ? stores.filter((s) => `${s.code} ${s.name}`.toLowerCase().includes(q)) : [...stores];
}
/** 生效日當天有效的責任門市（預先勾選用）；儲存時自生效日起整組取代。 */
export function assignedStoreIds(assignments: readonly RotationAssignment[], userId: string, on: string): string[] {
  return [...new Set(assignments.filter((a) => a.userId === userId && a.from <= on && (a.to === null || a.to >= on)).map((a) => a.storeId))];
}
/** 生效日之後已排定的異動（之後才開始、或排定要結束），儲存時會被取代，畫面要先列出。 */
export function laterAssignmentChanges(assignments: readonly RotationAssignment[], userId: string, on: string) {
  return assignments
    .filter((a) => a.userId === userId && (a.from > on || (a.to !== null && a.to >= on)))
    .map((a) => ({
      id: a.id,
      storeId: a.storeId,
      text: [a.from > on ? `${a.from} 起開始負責` : "", a.to !== null ? `負責到 ${a.to} 為止` : ""].filter(Boolean).join("，"),
    }));
}

/** 已登錄但有效項數未達單場門檻、又不是收尾場：不算場次。 */
export const isBelowMin = (s: RotationSession, minItems: number) =>
  s.status === "counted" && !s.isClosing && (s.validItems ?? 0) < minItems;
export const belowMinText = (minItems: number) => `未達 ${minItems} 項，不算場次`;
/** 日期已過還沒匯入盤點結果的排定場次。 */
export const isOverdue = (s: RotationSession, today: string) => s.status === "planned" && s.planDate < today;
export const sessionStatusText = (s: RotationSession, today: string) =>
  isOverdue(s, today) ? "待匯入" : SESSION_STATUS_TEXT[s.status];
/** 這一天能不能替這位人員新增排程（不含權限判斷；資料庫也會擋）。 */
export function canSchedule(member: RotationMember | undefined, day: string, today: string): boolean {
  return !!member?.isActive && day >= today && member.startedOn <= day && (!member.endedOn || member.endedOn >= day);
}
/** 主管可核可的待辦（不含自己的）。 */
export const decidablePending = (pending: readonly RotationSupportDay[] | undefined, meId: string) =>
  (pending ?? []).filter((d) => d.userId !== meId);
/** 該月沒有適用目標時的說明；有目標回空字串。 */
export function noTargetText(target: RotationTarget | null, targets: readonly RotationTarget[]): string {
  if (target) return "";
  const first = targets.map((t) => t.month).sort()[0];
  if (!first) return "還沒有設定任何目標，只顯示實績。";
  const [y, m] = first.split("-");
  return `這個月份還沒有設定目標（最早自 ${y} 年 ${Number(m)} 月起），只顯示實績。`;
}
export const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && new Set([...a, ...b]).size === a.length;
export const memberName = (members: readonly RotationMember[], userId: string) => members.find((m) => m.userId === userId)?.name || "（未知人員）";
/** 預設看哪位人員：自己是啟用中的盤點人員就看自己，否則主管看第一位啟用人員。 */
export function defaultMemberId(members: readonly RotationMember[], meId: string, manage: boolean): string {
  if (!manage || members.some((m) => m.userId === meId && m.isActive)) return meId;
  return members.find((m) => m.isActive)?.userId || meId;
}

/* ---------------- 行事曆週小計 ---------------- */
/** 一週 7 天（週一到週日）。 */
export const weekDates = (week: WeekRange) => Array.from({ length: 7 }, (_, i) => addDays(week.start, i));
/** 該週某人的小計：排了幾場、排定中選的儲位預估項數、已盤項數。 */
export function weekSummary(sessions: readonly RotationSession[], userId: string, week: WeekRange) {
  const mine = sessions.filter((s) => s.userId === userId && s.planDate >= week.start && s.planDate <= week.end && isActiveSession(s));
  return {
    count: mine.length,
    planned: mine.reduce((n, s) => n + (s.status === "planned" ? (s.plannedItems ?? 0) : 0), 0),
    done: mine.reduce((n, s) => n + (s.status === "counted" ? (s.validItems ?? 0) : 0), 0),
  };
}
/** 該週應排場次：有 KPI 就照 KPI（已扣假日與支援），否則用目標的每週天數 × 每日間數。0 表示不計。 */
export function weekSessionTarget(week: WeekKpi | undefined, target: RotationTarget | null): number {
  if (week && !week.applicable) return 0;
  const fromKpi = week?.items.find((i) => i.key === "sessions")?.target;
  return fromKpi ?? (target ? target.outingDaysPerWeek * target.storesPerDay : 8);
}
export function weekSummaryText(sum: ReturnType<typeof weekSummary>, target: number): string {
  return `排了 ${sum.count}${target ? `／${target}` : ""} 場、預估 ${fmt(sum.planned)} 項、已盤 ${fmt(sum.done)} 項`;
}

/* ---------------- 進度與儲位 ---------------- */
export const fmt = (n: number) => n.toLocaleString("zh-TW", { maximumFractionDigits: 2 });
/** 百分比無條件捨去；沒有應盤品項回 null。 */
export const percent = (done: number, total: number) => (total > 0 ? Math.floor((done * 100) / total) : null);
export type ProgressState = "todo" | "part" | "done" | "none";
export const progressState = (done: number, total: number): ProgressState =>
  total <= 0 ? "none" : done >= total ? "done" : done > 0 ? "part" : "todo";
export const PROGRESS_TEXT: Record<ProgressState, string> = { todo: "未開始", part: "進行中", done: "已完成", none: "尚無資料" };
export const stateOfStore = (s: RotationStore) => progressState(s.progress?.done ?? 0, s.progress?.total ?? 0);
export const keyLabel = (key: string) => key || "未設儲位";
/** 庫存同步超過 2 天（以台北日期算）要提醒。 */
export function isStale(syncedAt: string | null, today: string): boolean {
  if (!syncedAt) return true;
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date(syncedAt));
  return Date.parse(today) - Date.parse(day) > 2 * 86_400_000;
}
export function dateTimeText(value: string | null): string {
  if (!value) return "尚未同步";
  return new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
}

export type Location = RotationStoreProgress["locations"][number];
export type CellInfo = { keys: string[]; total: number; done: number };
/**
 * 把 DPOS 現用代碼的進度併到圖上的格子（多個代碼對到同一格就合併）。
 * unmapped＝圖上還找不到位置的代碼（不含未設儲位）。
 */
export function mapCells(map: RotationStoreMap, locations: readonly Location[]) {
  const onMap = new Set(map.pages.flatMap((p) => p.cells.map((c) => c[0])));
  const cellOf = new Map(map.links.filter((l) => onMap.has(l.cell)).map((l) => [l.key, l.cell]));
  const cells = new Map<string, CellInfo>();
  const unmapped: Location[] = [];
  for (const loc of locations) {
    if (!loc.key) continue;
    const cell = cellOf.get(loc.key);
    if (!cell) {
      unmapped.push(loc);
      continue;
    }
    const info = cells.get(cell) ?? { keys: [], total: 0, done: 0 };
    info.keys.push(loc.key);
    info.total += loc.total;
    info.done += loc.done;
    cells.set(cell, info);
  }
  for (const info of cells.values()) info.keys.sort();
  return { cells, unmapped };
}
/* ---------------- 儲位圖格子裡的字 ---------------- */
/** 畫圖時直向拉高的倍數：原圖最矮的格子只有 14 單位，不拉高放不下兩個號碼和剩幾項。 */
export const MAP_STRETCH = 1.5;
/** 一格要寫的字：DPOS 代碼、盤＋外盤號碼（相同只寫一次）、剩幾項；沒對到 DPOS 的格子只有外盤號碼。 */
export function cellParts(code: string, info: CellInfo | undefined): string[] {
  if (!info) return [`盤${code}`];
  const dpos = info.keys[0] + (info.keys.length > 1 ? `+${info.keys.length - 1}` : "");
  const outer = info.keys.length > 1 || info.keys[0] !== code ? [`盤${code}`] : [];
  return [dpos, ...outer, progressState(info.done, info.total) === "done" ? "✓完成" : `剩${info.total - info.done}`];
}
const textWidth = (s: string) => [...s].reduce((n, c) => n + (c === " " ? 0.3 : c.charCodeAt(0) > 255 ? 1 : 0.58), 0);
/** 全部的字都要寫出來：試各種分行與橫寫／直寫，挑字最大的排法（w、h 是拉高後的格子大小）。 */
export function fitCellText(parts: readonly string[], w: number, h: number): { rows: string[]; size: number; vertical: boolean } {
  let best = { rows: [] as string[], size: 0, vertical: false };
  for (const vertical of [false, true]) {
    const [long, short] = vertical ? [h, w] : [w, h];
    // 每個位元代表「這一段接在上一行後面」
    for (let mask = 0; mask < 1 << (parts.length - 1); mask += 1) {
      const rows = [parts[0]];
      for (let i = 1; i < parts.length; i += 1) {
        if ((mask >> (i - 1)) & 1) rows[rows.length - 1] += ` ${parts[i]}`;
        else rows.push(parts[i]);
      }
      const size = Math.min(14, (short - 1) / (rows.length * 1.05), (long - 2) / Math.max(...rows.map(textWidth)));
      // 直寫要明顯比較大才轉向
      if (size > best.size + (vertical && !best.vertical ? 0.5 : 0)) best = { rows, size, vertical };
    }
  }
  return best;
}

/** 依未盤項數由多到少。 */
export const byRemaining = (locations: readonly Location[]) =>
  [...locations].sort((a, b) => b.total - b.done - (a.total - a.done) || a.key.localeCompare(b.key));
/** 點一格：格內代碼全選著就全部取消，否則全部選起來。 */
export function toggleKeys(selected: readonly string[], keys: readonly string[]): string[] {
  const all = keys.every((k) => selected.includes(k));
  return all ? selected.filter((k) => !keys.includes(k)) : [...new Set([...selected, ...keys])];
}
export const remainingOf = (locations: readonly Location[], selected: readonly string[]) =>
  locations.reduce((n, l) => (selected.includes(l.key) ? n + l.total - l.done : n), 0);
/** 選的儲位太少時的提醒門檻（每間建議 300～350 項）。 */
export const SLOT_HINT_MIN = 300;
