// 主管工作安排：前後端共用型別。規格：docs/vue-workspace/parity-plan/work-planner-spec.md 第 4 節。
export type PlannerStatus = "todo" | "doing" | "done" | "blocked";
export type PlannerCheck = { t: string; done: boolean };
export type PlannerMember = { id: string; name: string; title: string | null; isActive: boolean };
export type PlannerProject = { id: string; name: string; archived: boolean };
export type PlannerTask = {
  id: string; projectId: string | null; title: string; description: string;
  ownerId: string; requesterId: string;
  startDate: string | null; dueDate: string | null; agreedDue: string | null;
  status: PlannerStatus; blockReason: string | null; returnReason: string | null; lastMoveReason: string | null;
  doneDate: string | null; // 台北日期
  isPrivate: boolean; checks: PlannerCheck[]; version: number; deletedAt?: string | null;
};
export type PlannerEvent = { id: string; at: string; actorName: string; action: string; changes: Record<string, any>; reason: string | null };
export type PlannerHoliday = { date: string; name: string; type: "national_holiday" | "substitute_holiday" | "makeup_workday" };
export type PlannerBoard = {
  me: string; today: string;
  caps: { edit: boolean; manage: boolean };
  circles: { id: string; name: string }[]; // 自己所屬
  circle: { id: string; name: string } | null;
  members: PlannerMember[]; // 有效成員依 sort_order；另含工作裡出現過的已移出者（isActive=false）
  projects: PlannerProject[]; tasks: PlannerTask[]; holidays: PlannerHoliday[];
};
export type PlannerTaskInput = Partial<Pick<PlannerTask, "title" | "projectId" | "ownerId" | "startDate" | "dueDate" | "description" | "checks" | "isPrivate">>;
