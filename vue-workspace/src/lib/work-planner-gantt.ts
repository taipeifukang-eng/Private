// 專案甘特圖的日期與座標計算（純函式）。畫面行為照 docs/vue-workspace/parity-plan/work-planner-mock.html。
import { addDays, diffDays, isLate } from "../../../lib/workspace/work-planner/rules";
import type { PlannerProject, PlannerTask } from "../../../lib/workspace/work-planner/types";

export type GanttZoom = "week" | "month";
type Dates = Pick<PlannerTask, "startDate" | "dueDate">;

const monthStart = (date: string) => `${date.slice(0, 7)}-01`;
const monthEnd = (date: string, after = 0) => {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m + after, 0)).toISOString().slice(0, 10);
};

/** 時間軸範圍：涵蓋所有工作日期，至少是本月起到三個月後的月底；最多前後各約五年，離譜的日期不會讓畫面卡死 */
export function ganttRange(tasks: Dates[], today: string) {
  const all = tasks.flatMap((t) => [t.startDate, t.dueDate]).filter((d): d is string => !!d);
  const min = addDays(today, -1826);
  const max = addDays(today, 1826);
  const sorted = [...all.map((d) => (d < min ? min : d > max ? max : d)), today, monthEnd(today, 3)].sort();
  const start = monthStart(sorted[0]);
  const end = monthEnd(sorted[sorted.length - 1]);
  const total = diffDays(start, end) + 1;
  return { start, end, total, days: Array.from({ length: total }, (_, i) => addDays(start, i)) };
}

/** 一天的像素寬。月檢視盡量把整段塞進可視寬度。 */
export function dayWidth(zoom: GanttZoom, available: number, total: number, narrow: boolean): number {
  if (zoom === "week") return 28;
  return Math.max(narrow ? 6 : 8, Math.floor((available / (total + 14)) * 10) / 10);
}

/** 右側多留幾天放負責人標籤 */
export const canvasWidth = (zoom: GanttZoom, total: number, dw: number) => Math.round((total + (zoom === "week" ? 8 : 18)) * dw);

export const monthLabel = (month: string) => `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月`;

/** 時間軸上的月份區塊 */
export function monthSpans(days: string[], dw: number) {
  const months = [...new Set(days.map((d) => d.slice(0, 7)))];
  return months.map((key) => ({
    key,
    label: monthLabel(key),
    x: diffDays(days[0], `${key}-01`) * dw,
    w: Number(monthEnd(`${key}-01`).slice(8)) * dw,
  }));
}

/** 工作條位置；沒有截止日回 null */
export function barGeometry(task: Dates, rangeStart: string, dw: number, narrow: boolean) {
  if (!task.dueDate) return null;
  const from = task.startDate && task.startDate <= task.dueDate ? task.startDate : task.dueDate;
  return { from, x: diffDays(rangeStart, from) * dw, w: Math.max((diffDays(from, task.dueDate) + 1) * dw, narrow ? 24 : 12) };
}

/**
 * 拖曳 days 天後的日期。resize＝拖右緣只改截止日（不可早於開始日）；否則整條移動，不可超出時間軸左緣。
 * days 回傳夾限後的實際天數。
 */
export function dragDates(task: Dates, days: number, resize: boolean, rangeStart: string) {
  const due = task.dueDate as string;
  const length = task.startDate && task.startDate <= due ? diffDays(task.startDate, due) : 0;
  let n = days;
  if (resize) n = Math.max(n, -length);
  // 原本就超出左緣的（離譜日期）不強推進來
  const room = diffDays(due, rangeStart) + length;
  if (room <= 0) n = Math.max(n, room);
  n ||= 0;
  const dueDate = addDays(due, n);
  // 原本沒有開始日的工作往右拉長，原截止日就變成開始日
  const startDate = resize
    ? task.startDate ?? (n > 0 ? due : null)
    : task.startDate ? addDays(task.startDate, n) : null;
  return { days: n, startDate, dueDate };
}

/** 專案列：未封存的專案，落後件數多的排前面（同件數照原順序） */
export function projectRows(projects: PlannerProject[], tasks: PlannerTask[], today: string) {
  const key = (t: PlannerTask) => t.startDate || t.dueDate || "9";
  return projects
    .filter((p) => !p.archived)
    .map((project) => {
      const list = tasks.filter((t) => t.projectId === project.id && !t.deletedAt).sort((a, b) => key(a).localeCompare(key(b)));
      const starts = list.map((t) => t.startDate || t.dueDate).filter((d): d is string => !!d).sort();
      const ends = list.map((t) => t.dueDate).filter((d): d is string => !!d).sort();
      return {
        project,
        tasks: list,
        done: list.filter((t) => t.status === "done").length,
        lates: list.filter((t) => isLate(t, today)),
        span: starts.length && ends.length ? { start: starts[0], end: ends[ends.length - 1] } : null,
      };
    })
    .sort((a, b) => b.lates.length - a.lates.length);
}

/** 打開時讓今天落在左側偏中的位置 */
export function todayScrollLeft(rangeStart: string, today: string, zoom: GanttZoom, dw: number, narrow: boolean): number {
  const lead = narrow ? 3 * dw + 10 : (zoom === "week" ? 10 : 28) * dw;
  return Math.max(0, diffDays(rangeStart, today) * dw - lead);
}
