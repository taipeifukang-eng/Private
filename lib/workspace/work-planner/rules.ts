// 主管工作安排：API 與前端共用的純函式（vue-workspace 以相對路徑匯入，不可用 Node 或瀏覽器專屬功能）。
// 規格：docs/vue-workspace/parity-plan/work-planner-spec.md 第 1、2、4 節。
import type { PlannerHoliday, PlannerStatus, PlannerTask } from "./types";

export const PLANNER_VIEW = "work_planner.board.view";
export const PLANNER_EDIT = "work_planner.board.edit";
export const PLANNER_MANAGE = "work_planner.board.manage";

/** 資料庫語意，只看權限集合。edit、manage 都含 view；manage 不含 edit。 */
export function plannerCaps(permissions: { has(code: string): boolean }) {
  const edit = permissions.has(PLANNER_EDIT);
  const manage = permissions.has(PLANNER_MANAGE);
  return { view: edit || manage || permissions.has(PLANNER_VIEW), edit, manage };
}

export const STATUS_LABEL: Record<PlannerStatus, string> = { todo: "未開始", doing: "進行中", done: "完成", blocked: "卡住" };

export function isLate(task: Pick<PlannerTask, "dueDate" | "status">, today: string): boolean {
  return !!task.dueDate && task.dueDate < today && task.status !== "done";
}
/** 日期改過：截止日與約定截止日不同 */
export function isMoved(task: Pick<PlannerTask, "dueDate" | "agreedDue">): boolean {
  return task.dueDate !== task.agreedDue;
}

// 以下身分規則只看人與工作的關係；有沒有編輯權（caps.edit）由呼叫端另外判斷。
type Parties = Pick<PlannerTask, "ownerId" | "requesterId">;
export const canEditTask = (task: Parties, me: string): boolean => task.ownerId === me || task.requesterId === me;
export const canChangeStatus = (task: Parties, me: string): boolean => task.ownerId === me;
export const canReturn = (task: Parties & Pick<PlannerTask, "status">, me: string): boolean =>
  task.requesterId === me && task.ownerId !== me && task.status === "done";
/** 改負責人、設私人、刪除 */
export const canAdminTask = (task: Parties, me: string): boolean => task.requesterId === me;
type Due = Pick<PlannerTask, "dueDate" | "agreedDue">;
/** 負責人改別人交辦工作的截止日要填原因；從沒填過、第一次填上不用（清空後再填仍要） */
export function needsDueReason(task: Parties & Due, me: string, newDue: string | null): boolean {
  return task.ownerId === me && task.requesterId !== me && (task.dueDate ?? task.agreedDue) !== null && newDue !== task.dueDate;
}
/** 負責人第一次替交辦工作填截止日，清回空白會留下約定日（變成「日期改過」），所以這種情況不提供日期復原 */
export function canUndoDue(task: Parties & Due, me: string, newDue: string | null): boolean {
  return !(task.ownerId === me && task.requesterId !== me && task.dueDate === null && task.agreedDue === null && newDue !== null);
}

// 日期一律是 YYYY-MM-DD 字串，用 UTC 運算避免時區誤差。
// 可填的範圍（資料庫同樣限制）；打成民國年會讓甘特圖時間軸拉到上千年、畫面卡死
export const DATE_MIN = "2000-01-01";
export const DATE_MAX = "2100-12-31";
export const inDateRange = (date: string): boolean => date >= DATE_MIN && date <= DATE_MAX;
const toMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const weekday = (date: string) => new Date(toMs(date)).getUTCDay();
const DAY_MS = 86400000;

export function addDays(date: string, days: number): string {
  return new Date(toMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}
/** to 減 from 的天數 */
export function diffDays(from: string, to: string): number {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS);
}
export function formatDate(date: string | null): string {
  if (!date) return "未排日期";
  const [, m, d] = date.split("-").map(Number);
  return `${m}/${d}（${"日一二三四五六"[weekday(date)]}）`;
}
/** 週一到週日 */
export function weekRange(today: string): { start: string; end: string } {
  const start = addDays(today, -((weekday(today) + 6) % 7));
  return { start, end: addDays(start, 6) };
}
/** 週末或國定假日；補班日不算假日。holidayMap 以日期為鍵。 */
export function isOffDay(date: string, holidayMap: ReadonlyMap<string, Pick<PlannerHoliday, "type">>): boolean {
  const holiday = holidayMap.get(date);
  if (holiday) return holiday.type !== "makeup_workday";
  const w = weekday(date);
  return w === 0 || w === 6;
}

const ERROR_TEXT: Record<string, string> = {
  not_found: "找不到這筆資料，可能已被刪除",
  forbidden: "你沒有權限做這個操作",
  conflict: "這件工作剛被別人改過，已重新載入",
  reason_required: "請填寫原因",
  invalid_title: "工作名稱要填 1～60 個字",
  invalid_dates: "日期不正確：有開始日就要有截止日、開始日不可晚於截止日，年份要在 2000 到 2100 之間",
  invalid_owner: "負責人必須是這個工作圈的有效成員",
  invalid_project: "這個專案不存在或已封存",
  invalid_checks: "檢查清單最多 30 項，每項要填 1～100 個字",
  invalid_status: "目前的狀態不能做這個操作",
  invalid_name: "名稱不可空白，也不可太長",
  duplicate_name: "已經有相同的名稱",
  invalid_input: "資料格式不正確，請檢查後再試",
  successor_required: "這位成員還有未完成的工作，請指定接手人",
  invalid_successor: "接手人必須是這個工作圈的另一位有效成員",
  already_member: "這個人已經是成員了",
  expired: "刪除超過 30 天，已經不能救回",
};
export function errorText(code: string): string {
  return Object.prototype.hasOwnProperty.call(ERROR_TEXT, code) ? ERROR_TEXT[code] : "操作失敗，請稍後再試";
}
