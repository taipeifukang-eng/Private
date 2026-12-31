// 盤點輪盤每週 KPI 計算：純函式，沒有 I/O、不讀系統時間（today 由呼叫端傳入台北日期）。
// 規格：inventory-rotation-batch1-plan.md 第 4 節「每週 KPI」。週＝週一到週日。
// 回傳值單位：兩間達成率、完成率是百分比 0～100；其餘是天數、場次、項數。
import { calendarYearReady, isWorkday, type WorkCalendar } from "../general-affairs/workdays-rules";
import { monthOf } from "./dates";
import { monthWeeks, weekDays } from "./week";
import type { CoverageKpi, KpiItem, MemberKpi, RotationDayNote, RotationSession, RotationSupportDay, RotationTarget, WeekKpi, WeekRange } from "./types";

/** 大盤月份（直營、加盟都在 7～9 月大盤），不計 KPI。 */
export const FULL_COUNT_MONTHS: readonly number[] = [7, 8, 9];

/** 沒有任何適用目標時，實績仍用這組門檻計算（目標顯示空白、不判達標）。 */
export const FALLBACK = { outingDaysPerWeek: 4, storesPerDay: 2, minItems: 200, dailyMinItems: 600, dailyGoalItems: 700, closeWorkdays: 5 };

/** 該月適用目標：生效月份 ≤ 該月的最新一筆；沒有回 null。 */
export function pickTarget(targets: readonly RotationTarget[], month: string): RotationTarget | null {
  let best: RotationTarget | null = null;
  for (const t of targets) {
    if (t.month <= month && (!best || t.month > best.month)) best = t;
  }
  return best;
}

export type MergedSession = { storeId: string; day: string; validItems: number; isClosing: boolean; effective: boolean };

/**
 * 把 counted 場次依「同店同日」合併成一場，再判斷是否有效（合併後有效項數 ≥ 單場門檻，或收尾場）。
 * 匯入的場次 valid_items 已是本輪第一次盤到的品號數，相加不會重複。
 */
export function mergeSessions(sessions: readonly RotationSession[], minItems: number): MergedSession[] {
  const map = new Map<string, MergedSession>();
  for (const s of sessions) {
    if (s.status !== "counted") continue;
    const key = `${s.storeId}|${s.planDate}`;
    const cur = map.get(key) ?? { storeId: s.storeId, day: s.planDate, validItems: 0, isClosing: false, effective: false };
    cur.validItems += s.validItems ?? 0;
    cur.isClosing = cur.isClosing || s.isClosing;
    cur.effective = cur.isClosing || cur.validItems >= minItems;
    map.set(key, cur);
  }
  return Array.from(map.values());
}

const fullCount = (day: string) => FULL_COUNT_MONTHS.includes(Number(day.slice(5, 7)));

export type MemberKpiInput = {
  userId: string;
  month: string;
  today: string;
  calendar: WorkCalendar;
  /** 所有目標；每週適用「該週週日所在月份」的目標。 */
  targets: readonly RotationTarget[];
  /** 以下三份清單可含其他人、其他週，函式內部會過濾。 */
  sessions: readonly RotationSession[];
  supportDays: readonly RotationSupportDay[];
  dayNotes: readonly RotationDayNote[];
};

export function computeWeekKpi(input: Omit<MemberKpiInput, "month">, week: WeekRange): WeekKpi {
  const { userId, today, calendar } = input;
  const target = pickTarget(input.targets, monthOf(week.end));
  const rule = target ?? FALLBACK;
  // 7～9 月的日子整天不計
  const days = weekDays(week.start).filter((d) => !fullCount(d));
  const inWeek = new Set(days);
  const mine = input.sessions.filter((s) => s.userId === userId && inWeek.has(s.planDate));
  const merged = mergeSessions(mine, rule.minItems);
  const effective = merged.filter((m) => m.effective);
  const effectiveByDay = new Map<string, number>();
  for (const m of effective) effectiveByDay.set(m.day, (effectiveByDay.get(m.day) ?? 0) + 1); // 合併後一店一筆，即不同門市數

  // 已核可支援日（同一天合計最多 1 天）
  const support = new Map<string, number>();
  for (const d of input.supportDays) {
    if (d.userId !== userId || d.status !== "approved" || !inWeek.has(d.day)) continue;
    support.set(d.day, Math.min(1, (support.get(d.day) ?? 0) + d.fraction));
  }

  const workdayList = days.filter((d) => isWorkday(calendar, d));
  let deductedDays = 0;
  for (const day of workdayList) {
    const f = support.get(day) ?? 0;
    if (f >= 1 && effectiveByDay.has(day)) continue; // 全天支援但當天仍完成有效場次：不扣
    deductedDays += f;
  }
  const workable = workdayList.length - deductedDays;
  const outingTarget = Math.min(rule.outingDaysPerWeek, Math.round((rule.outingDaysPerWeek * workable) / 5));
  const sessionTarget = outingTarget * rule.storesPerDay;

  // 兩間達成率
  const dayMap = new Map<string, RotationSession[]>();
  for (const s of mine) {
    if (s.status === "cancelled" || s.planDate > today) continue;
    const list = dayMap.get(s.planDate);
    if (list) list.push(s);
    else dayMap.set(s.planDate, [s]);
  }
  let rateDays = 0;
  let metDays = 0;
  const unmetDays: WeekKpi["unmetDays"] = [];
  for (const day of Array.from(dayMap.keys()).sort()) {
    const list = dayMap.get(day)!;
    if (day === today && list.some((s) => s.status === "planned")) continue; // 今天還沒做完
    const done = effectiveByDay.get(day) ?? 0;
    const f = support.get(day) ?? 0;
    if (f >= 1 && done === 0) continue; // 全天支援且沒出盤：不進分母
    const required = f > 0 ? 1 : rule.storesPerDay;
    rateDays += 1;
    if (done >= required) {
      metDays += 1;
      continue;
    }
    const note = input.dayNotes.find((n) => n.userId === userId && n.day === day)?.reason?.trim();
    const missed = list.find((s) => s.status === "missed" && s.reason?.trim())?.reason?.trim();
    unmetDays.push({ day, done, required, reason: note || missed || null });
  }

  // 每日品項：出盤日（排除含收尾場的日子）當天所有已盤場次合計（未滿單場門檻的也算項數）
  const closingDays = new Set(merged.filter((m) => m.isClosing).map((m) => m.day));
  const itemDays = new Set(Array.from(effectiveByDay.keys()).filter((d) => !closingDays.has(d)));
  const itemSum = merged.reduce((sum, m) => (itemDays.has(m.day) ? sum + m.validItems : sum), 0);
  const perDay = itemDays.size ? Math.floor(itemSum / itemDays.size) : null;

  // 百分比無條件捨去，避免差一天卻顯示 100%
  const rate = rateDays ? Math.floor((metDays * 100) / rateDays) : null;

  const applicable = days.length > 0;
  const judge = applicable && workable > 0 && week.start <= today && target !== null;
  const item = (key: KpiItem["key"], goal: number | null, actual: number | null, status: KpiItem["status"]): KpiItem => ({
    key,
    target: target && applicable && workable > 0 ? goal : null,
    actual,
    status: !judge || actual === null ? "none" : status,
  });
  const met = (ok: boolean) => (ok ? "met" : "unmet") as KpiItem["status"];
  const dailyStatus = perDay === null ? "none" : perDay >= rule.dailyGoalItems ? "met" : perDay >= rule.dailyMinItems ? "min" : "unmet";

  return {
    start: week.start,
    end: week.end,
    applicable,
    inProgress: week.start <= today && today <= week.end,
    workdays: workdayList.length,
    deductedDays,
    items: [
      item("outing_days", outingTarget, effectiveByDay.size, met(effectiveByDay.size >= outingTarget)),
      item("sessions", sessionTarget, effective.length, met(effective.length >= sessionTarget)),
      item("two_store_rate", 100, rate, met(metDays === rateDays)),
      { ...item("daily_items", rule.dailyGoalItems, perDay, dailyStatus), floor: target && applicable && workable > 0 ? rule.dailyMinItems : null },
      // 結案時效：第一批還沒有結案流程，固定「尚無資料」
      item("close_time", rule.closeWorkdays, null, "none"),
    ],
    invalidSessions: merged.length - effective.length,
    unmetDays,
  };
}

/** 門市完成率（以品項加總）對當月里程碑；一間都沒有同步資料時為尚無資料。 */
export function coverageKpi(
  progress: readonly { total: number; done: number; syncedAt?: string | null }[],
  milestone: { minPct: number; goalPct: number } | null,
): CoverageKpi {
  const total = progress.reduce((s, p) => s + p.total, 0);
  const done = progress.reduce((s, p) => s + p.done, 0);
  const reached = (pct: number) => done * 100 >= pct * total;
  // 有門市從沒同步過庫存就少了分母，不判斷是否達標
  const unsynced = progress.filter((p) => p.syncedAt === null).length;
  return {
    ...(unsynced ? { unsynced } : {}),
    storeCount: progress.length,
    total,
    done,
    pct: total ? Math.floor((done * 1000) / total) / 10 : null,
    minPct: milestone?.minPct ?? null,
    goalPct: milestone?.goalPct ?? null,
    status: !total || !milestone || unsynced ? "none" : reached(milestone.goalPct) ? "met" : reached(milestone.minPct) ? "min" : "unmet",
  };
}

export function computeMemberKpi(input: MemberKpiInput, coverage: CoverageKpi): MemberKpi {
  return {
    userId: input.userId,
    month: input.month,
    calendarReady: calendarYearReady(input.calendar, Number(input.month.slice(0, 4))),
    weeks: monthWeeks(input.month).map((w) => computeWeekKpi(input, w)),
    coverage,
  };
}
