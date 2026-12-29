// 工作安排的讀取（伺服器端）。用 service role 讀取，所以「只看自己的圈」與私人工作過濾都在這裡做。
import { checked, type Context } from "../server";
import { isId, PlannerError } from "./api-rules";
import { plannerCaps } from "./rules";
import type { PlannerBoard, PlannerEvent, PlannerHoliday, PlannerMember, PlannerTask } from "./types";

type Ctx = Pick<Context, "admin" | "user" | "permissions">;
const PAGE = 500;
const DAY_MS = 86400000;
const TASK_COLS =
  "id,circle_id,project_id,title,description,owner_id,requester_id,start_date,due_date,agreed_due,status,block_reason,return_reason,last_move_reason,done_at,is_private,checks,version,deleted_at";

export const taipeiDate = (at: string | number | Date) => new Date(at).toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });

/** 分頁讀完，避免被 Supabase 單次 1000 筆上限截斷。query 必須帶固定排序。 */
export async function readAll(query: () => any): Promise<any[]> {
  const out: any[] = [];
  for (let start = 0; ; start += PAGE) {
    const rows = (checked(await query().range(start, start + PAGE - 1)) || []) as any[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
async function profiles(ctx: Ctx, ids: string[]) {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const out = new Map<string, { name: string; title: string | null }>();
  for (let i = 0; i < unique.length; i += 100) {
    const rows = (checked(await ctx.admin.from("profiles").select("id,full_name,job_title").in("id", unique.slice(i, i + 100))) || []) as any[];
    for (const p of rows) out.set(p.id, { name: p.full_name || "未設定姓名", title: p.job_title || null });
  }
  return out;
}
const person = (names: Awaited<ReturnType<typeof profiles>>, id: string, isActive: boolean): PlannerMember => ({
  id,
  name: names.get(id)?.name ?? "未設定姓名",
  title: names.get(id)?.title ?? null,
  isActive,
});

/** 自己是有效成員的工作圈（依建立順序）。 */
export async function myCircles(ctx: Ctx): Promise<{ id: string; name: string }[]> {
  const mine = await readAll(() => ctx.admin.from("work_planner_members").select("circle_id").eq("user_id", ctx.user.id).eq("is_active", true).order("circle_id"));
  if (!mine.length) return [];
  const rows = await readAll(() =>
    ctx.admin.from("work_planner_circles").select("id,name").in("id", mine.map((m) => m.circle_id)).eq("is_active", true).order("created_at").order("id"),
  );
  return rows.map((c) => ({ id: c.id, name: c.name }));
}
/** 指定的圈不是自己的一律當作找不到；沒指定就取第一個。 */
function pickCircle(circles: { id: string; name: string }[], requested: string | null) {
  if (!requested) return circles[0] ?? null;
  const found = circles.find((c) => c.id === requested);
  if (!found) throw new PlannerError("not_found");
  return found;
}
/** 私人工作只有負責人與交辦人看得到。 */
const visible = (row: any, me: string) => !row.is_private || row.owner_id === me || row.requester_id === me;

function toTask(r: any): PlannerTask {
  return {
    id: r.id,
    projectId: r.project_id ?? null,
    title: r.title,
    description: r.description ?? "",
    ownerId: r.owner_id,
    requesterId: r.requester_id,
    startDate: r.start_date ?? null,
    dueDate: r.due_date ?? null,
    agreedDue: r.agreed_due ?? null,
    status: r.status,
    blockReason: r.block_reason ?? null,
    returnReason: r.return_reason ?? null,
    lastMoveReason: r.last_move_reason ?? null,
    doneDate: r.done_at ? taipeiDate(r.done_at) : null,
    isPrivate: !!r.is_private,
    checks: Array.isArray(r.checks) ? r.checks : [],
    version: r.version,
  };
}

async function publishedHolidays(ctx: Ctx): Promise<PlannerHoliday[]> {
  const imports = await readAll(() => ctx.admin.from("organization_calendar_holiday_imports").select("id").eq("status", "published").order("id"));
  if (!imports.length) return [];
  const rows = await readAll(() =>
    ctx.admin.from("organization_calendar_holidays").select("holiday_date,name,day_type").in("import_id", imports.map((i) => i.id)).order("holiday_date").order("import_id"),
  );
  return rows.map((h) => ({ date: h.holiday_date, name: h.name, type: h.day_type }));
}

export async function loadBoard(ctx: Ctx, requested: string | null): Promise<PlannerBoard> {
  const me = ctx.user.id;
  const caps = plannerCaps(ctx.permissions);
  const circles = await myCircles(ctx);
  const circle = pickCircle(circles, requested);
  const base = { me, today: taipeiDate(Date.now()), caps: { edit: caps.edit, manage: caps.manage }, circles, circle };
  if (!circle) return { ...base, members: [], projects: [], tasks: [], holidays: [] };
  const [memberRows, projectRows, taskRows, holidays] = await Promise.all([
    readAll(() => ctx.admin.from("work_planner_members").select("user_id,sort_order,is_active").eq("circle_id", circle.id).order("sort_order").order("user_id")),
    readAll(() => ctx.admin.from("work_planner_projects").select("id,name,archived_at").eq("circle_id", circle.id).order("created_at").order("id")),
    readAll(() => ctx.admin.from("work_planner_tasks").select(TASK_COLS).eq("circle_id", circle.id).is("deleted_at", null).order("created_at").order("id")),
    publishedHolidays(ctx),
  ]);
  const tasks = taskRows.filter((r) => visible(r, me)).map(toTask);
  const active: string[] = memberRows.filter((m) => m.is_active).map((m) => m.user_id);
  // 工作裡出現過的已移出者也要能顯示姓名。只看看得到的工作。
  const gone = Array.from(new Set(tasks.flatMap((t) => [t.ownerId, t.requesterId]))).filter((id) => !active.includes(id));
  const names = await profiles(ctx, [...active, ...gone]);
  return {
    ...base,
    members: [...active.map((id) => person(names, id, true)), ...gone.map((id) => person(names, id, false))],
    projects: projectRows.map((p) => ({ id: p.id, name: p.name, archived: !!p.archived_at })),
    tasks,
    holidays,
  };
}

/**
 * 曾是私人、後來公開的工作：公開前不是當事人（或公開後才接手）的人，看不到公開前的紀錄。
 * 公開那一筆只留「私人：是改為否」，同時改的舊名稱與原因不給。
 */
export function visibleEvents(rows: any[], task: { owner_id: string; requester_id: string }, me: string): any[] {
  let opened = -1;
  rows.forEach((e, i) => e.changes?.is_private?.to === false && (opened = i));
  if (opened < 0) return rows;
  const later = rows.slice(opened + 1);
  const joinedLater = later.some((e) => e.changes?.owner_id?.to === me || e.changes?.requester_id?.to === me);
  if ((task.owner_id === me || task.requester_id === me) && !joinedLater) return rows;
  return [{ ...rows[opened], changes: { is_private: rows[opened].changes.is_private }, reason: null }, ...later];
}

export async function loadEvents(ctx: Ctx, taskId: string): Promise<{ events: PlannerEvent[] }> {
  if (!isId(taskId)) throw new PlannerError("not_found");
  const me = ctx.user.id;
  const task = checked(
    await ctx.admin.from("work_planner_tasks").select("id,circle_id,owner_id,requester_id,is_private,deleted_at").eq("id", taskId).maybeSingle(),
  ) as any;
  // 已刪除的工作只有交辦人（能救回的人）看得到。
  if (!task || !visible(task, me) || (task.deleted_at && task.requester_id !== me)) throw new PlannerError("not_found");
  if (!(await myCircles(ctx)).some((c) => c.id === task.circle_id)) throw new PlannerError("not_found");
  const all = await readAll(() =>
    ctx.admin.from("work_planner_events").select("id,actor_id,action,changes,reason,created_at").eq("task_id", taskId).order("created_at").order("id"),
  );
  const rows = visibleEvents(all, task, me);
  const names = await profiles(ctx, rows.map((e) => e.actor_id));
  return {
    events: rows.map((e) => ({ id: e.id, at: e.created_at, actorName: names.get(e.actor_id)?.name ?? "未設定姓名", action: e.action, changes: e.changes ?? {}, reason: e.reason ?? null })),
  };
}

/** 已刪除且還能救回的工作：30 天內、自己是交辦人。 */
export async function loadTrash(ctx: Ctx, requested: string | null): Promise<{ tasks: PlannerTask[] }> {
  const circle = pickCircle(await myCircles(ctx), requested);
  if (!circle) return { tasks: [] };
  const since = new Date(Date.now() - 30 * DAY_MS).toISOString();
  const rows = await readAll(() =>
    ctx.admin.from("work_planner_tasks").select(TASK_COLS).eq("circle_id", circle.id).eq("requester_id", ctx.user.id).gte("deleted_at", since).order("deleted_at", { ascending: false }).order("id"),
  );
  return { tasks: rows.map((r) => ({ ...toTask(r), deletedAt: r.deleted_at })) };
}

/** 管理畫面：所有工作圈與成員（含已移出者）。不含任何工作資料。 */
export async function loadAdmin(ctx: Ctx) {
  const [circles, members] = await Promise.all([
    readAll(() => ctx.admin.from("work_planner_circles").select("id,name").eq("is_active", true).order("created_at").order("id")),
    readAll(() => ctx.admin.from("work_planner_members").select("circle_id,user_id,sort_order,is_active").order("circle_id").order("sort_order").order("user_id")),
  ]);
  const names = await profiles(ctx, members.map((m) => m.user_id));
  return {
    circles: circles.map((c) => {
      const own = members.filter((m) => m.circle_id === c.id);
      return {
        id: c.id,
        name: c.name,
        members: [...own.filter((m) => m.is_active), ...own.filter((m) => !m.is_active)].map((m) => person(names, m.user_id, !!m.is_active)),
      };
    }),
  };
}
