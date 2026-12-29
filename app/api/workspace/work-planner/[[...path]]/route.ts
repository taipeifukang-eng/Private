import { NextRequest } from "next/server";
import { normalizePeopleQuery } from "@/lib/workspace/calendar-rules";
import { searchActivePeople } from "@/lib/workspace/people-search";
import { checkOrigin, context, failed, respond, WorkspaceError, type Context } from "@/lib/workspace/server";
import {
  isId, parseCircleId, parseCreate, parseMember, parseName, parseProjectPatch, parseReturn, parseSort, parseStatus,
  parseSuccessor, parseUpdate, parseVersion, PlannerError,
} from "@/lib/workspace/work-planner/api-rules";
import { loadAdmin, loadBoard, loadEvents, loadTrash } from "@/lib/workspace/work-planner/queries";
import { plannerCaps } from "@/lib/workspace/work-planner/rules";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 工作安排（規格 docs/vue-workspace/parity-plan/work-planner-spec.md 第 4 節）。
// 權限碼在這裡檢查（資料庫語意，管理員沒勾也 403）；成員、負責人／交辦人等身分規則由資料庫函式檢查。
function need(ctx: Context, cap: "view" | "edit" | "manage") {
  if (!plannerCaps(ctx.permissions)[cap]) throw new PlannerError("forbidden");
}
async function readJson(request: Request): Promise<any> {
  const raw = await request.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new PlannerError("invalid_input");
  }
}
function id(v: string): string {
  if (!isId(v)) throw new PlannerError("not_found");
  return v;
}
/** 呼叫資料庫函式；業務拒絕回 {ok:false, code}。 */
async function rpc(ctx: Context, fn: string, args: Record<string, unknown>) {
  const res = await ctx.admin.rpc(fn, { p_actor: ctx.user.id, ...args });
  if (res.error) {
    console.error("[workspace/work-planner] rpc failed:", fn, res.error.message);
    throw new WorkspaceError(503, "資料讀取或寫入失敗，請稍後重試");
  }
  const { ok, code, ...data } = (res.data || {}) as Record<string, any>;
  if (!ok) throw new PlannerError(String(code));
  return respond(data);
}

async function get(ctx: Context, path: string[], url: URL) {
  const [a, b] = path;
  const circle = url.searchParams.get("circle");
  if (a === "admin") {
    need(ctx, "manage");
    if (path.length === 1) return respond(await loadAdmin(ctx));
    if (path.length === 2 && b === "people") {
      const { query, tooShort, tooLong } = normalizePeopleQuery(url.searchParams.get("q"));
      if (tooLong) throw new PlannerError("invalid_input");
      return respond({ people: tooShort ? [] : await searchActivePeople(ctx, query) });
    }
  } else {
    need(ctx, "view");
    if (path.length === 0) return respond(await loadBoard(ctx, circle && parseCircleId(circle)));
    if (path.length === 1 && a === "trash") return respond(await loadTrash(ctx, circle && parseCircleId(circle)));
    if (path.length === 3 && a === "tasks" && path[2] === "events") return respond(await loadEvents(ctx, b));
  }
  throw new WorkspaceError(404, "找不到此操作");
}

async function write(ctx: Context, method: string, path: string[], request: Request) {
  const [a, b, c, d] = path;
  const n = path.length;
  if (a === "admin" && b === "circles") {
    need(ctx, "manage");
    if (n === 2 && method === "POST")
      return rpc(ctx, "work_planner_circle_save", { p_id: null, p_name: parseName(await readJson(request), 30) });
    if (n === 3 && method === "PATCH")
      return rpc(ctx, "work_planner_circle_save", { p_id: id(c), p_name: parseName(await readJson(request), 30) });
    if (n === 4 && d === "members" && method === "POST")
      return rpc(ctx, "work_planner_member_add", { p_circle: id(c), p_user: parseMember(await readJson(request)) });
    if (n === 4 && d === "members" && method === "PUT")
      return rpc(ctx, "work_planner_member_sort", { p_circle: id(c), p_user_ids: parseSort(await readJson(request)) });
    if (n === 5 && d === "members" && method === "DELETE")
      return rpc(ctx, "work_planner_member_remove", { p_circle: id(c), p_user: id(path[4]), p_successor: parseSuccessor(await readJson(request)) });
  } else if (a === "tasks") {
    need(ctx, "edit");
    if (n === 1 && method === "POST") {
      const body = parseCreate(await readJson(request), ctx.user.id);
      return rpc(ctx, "work_planner_task_create", { p_circle: body.circleId, p_tasks: body.tasks });
    }
    if (n === 2 && method === "PATCH") {
      const taskId = id(b);
      const body = parseUpdate(await readJson(request));
      return rpc(ctx, "work_planner_task_update", { p_id: taskId, p_version: body.version, p_patch: body.patch, p_reason: body.reason });
    }
    if (n === 2 && method === "DELETE") {
      const taskId = id(b);
      return rpc(ctx, "work_planner_task_delete", { p_id: taskId, p_version: parseVersion(await readJson(request)) });
    }
    if (n === 3 && method === "POST" && c === "status") {
      const taskId = id(b);
      const body = parseStatus(await readJson(request));
      return rpc(ctx, "work_planner_task_status", { p_id: taskId, p_version: body.version, p_status: body.status, p_reason: body.reason });
    }
    if (n === 3 && method === "POST" && c === "return") {
      const taskId = id(b);
      const body = parseReturn(await readJson(request));
      return rpc(ctx, "work_planner_task_return", { p_id: taskId, p_version: body.version, p_reason: body.reason });
    }
    if (n === 3 && method === "POST" && c === "restore") return rpc(ctx, "work_planner_task_restore", { p_id: id(b) });
  } else if (a === "projects") {
    need(ctx, "edit");
    if (n === 1 && method === "POST") {
      const body = await readJson(request);
      const name = parseName(body, 60);
      return rpc(ctx, "work_planner_project_save", { p_circle: parseCircleId(body.circleId), p_id: null, p_name: name });
    }
    if (n === 2 && method === "PATCH") {
      const projectId = id(b);
      const patch = parseProjectPatch(await readJson(request));
      if ("archived" in patch) return rpc(ctx, "work_planner_project_archive", { p_id: projectId, p_archived: patch.archived });
      // 改名時圈由專案本身判斷（p_circle 給 null），成員身分由函式檢查。
      return rpc(ctx, "work_planner_project_save", { p_circle: null, p_id: projectId, p_name: patch.name });
    }
  }
  throw new WorkspaceError(404, "找不到此操作");
}

async function run(request: NextRequest, path: string[], method: string) {
  try {
    if (method !== "GET") checkOrigin(request);
    const ctx = await context({ profile: false });
    return method === "GET" ? await get(ctx, path, new URL(request.url)) : await write(ctx, method, path, request);
  } catch (e) {
    if (e instanceof PlannerError) return respond({ error: e.message, code: e.code }, e.status);
    return failed(e);
  }
}
type C = { params: { path?: string[] } };
export const GET = (r: NextRequest, c: C) => run(r, c.params.path || [], "GET");
export const POST = (r: NextRequest, c: C) => run(r, c.params.path || [], "POST");
export const PUT = (r: NextRequest, c: C) => run(r, c.params.path || [], "PUT");
export const PATCH = (r: NextRequest, c: C) => run(r, c.params.path || [], "PATCH");
export const DELETE = (r: NextRequest, c: C) => run(r, c.params.path || [], "DELETE");
