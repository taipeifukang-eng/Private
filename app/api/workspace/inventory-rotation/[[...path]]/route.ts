import { NextRequest } from "next/server";
import { checked, checkOrigin, context, failed, respond, uuid, WorkspaceError, type Context } from "@/lib/workspace/server";
import { hasRotationAccess, rotationCaps } from "@/lib/workspace/inventory-rotation/access";
import {
  parseAssignmentsBody, parseCandidateQuery, parseDayNoteBody, parseMemberBody, parseMilestoneBody, parseMonth,
  parseSessionActionBody, parseSessionCreateBody, parseSlotsBody, parseSupportActionBody, parseSupportCreateBody, parseTargetBody,
  RotationHttpError,
} from "@/lib/workspace/inventory-rotation/api-rules";
import { monthEnd, monthOf, monthStart, monthWorkdays, taipeiToday } from "@/lib/workspace/inventory-rotation/dates";
import { computeMemberKpi, coverageKpi, pickTarget } from "@/lib/workspace/inventory-rotation/kpi";
import { all, allIn, need, profilesByIds, readJson, readRpc, rpc } from "@/lib/workspace/inventory-rotation/server/common";
import { commitImport, getImport, previewImport, voidImport } from "@/lib/workspace/inventory-rotation/server/import";
import { getStore, writeStore } from "@/lib/workspace/inventory-rotation/server/stores";
import { monthWeeks } from "@/lib/workspace/inventory-rotation/week";
import { calendarYearReady, isWorkday, type WorkCalendar } from "@/lib/workspace/general-affairs/workdays-rules";
import type {
  RotationAssignment, RotationCaps, RotationDayNote, RotationMember, RotationMilestone, RotationOverview, RotationProgress,
  RotationSession, RotationStore, RotationSupportDay, RotationTarget,
} from "@/lib/workspace/inventory-rotation/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 盤點輪盤（規格 docs/vue-workspace/parity-plan/inventory-rotation-batch1-plan.md 第 4 節）。路徑：
//   GET   ?month=YYYY-MM      月曆、設定、進度與每週 KPI（任一輪盤權限；非主管只拿得到自己的資料）
//   GET   /candidates?q=      盤點人員候選（kpi_manage）
//   GET   /stores/:id/progress｜items?key=｜map      （plan、import、kpi_manage）
//   GET   /sessions/:id/import                       （本人或 kpi_manage）
//   PUT   /members  /assignments  /targets  /milestones  /stores/:id/scope   （kpi_manage）
//   POST  /stores/:id/restart                                               （kpi_manage）
//   POST  /support-days    PATCH /support-days/:id   （kpi_own）
//   POST  /sessions        PATCH /sessions/:id       PUT /sessions/:id/slots  （plan）
//   POST  /sessions/:id/import/preview｜import        （import；multipart）
//   POST  /sessions/:id/import/void                  （kpi_manage；作廢匯錯場次的匯入）
//   PUT   /day-notes                                 （plan 或 kpi_own）
// 權限只認角色權限集合（管理員沒勾碼一樣 403），不以盤點模組權限代替；寫入規則由資料庫函式再擋一次。
// 門市人員沒有任何 inventory.rotation 權限，整支 API 一律 403（行程與清單對門市保密）。
const HQ_CODE = "0000";
/** 已發布年曆的年度，以及區間內的假日與補班日。 */
async function loadCalendar(ctx: Context, from: string, to: string): Promise<WorkCalendar> {
  const imports = (checked(await ctx.admin.from("organization_calendar_holiday_imports").select("id,calendar_year").eq("status", "published")) || []) as any[];
  const days: WorkCalendar["days"] = {};
  const writable = days as Record<string, WorkCalendar["days"][string]>;
  if (imports.length) {
    const rows = (checked(
      await ctx.admin.from("organization_calendar_holidays").select("holiday_date,day_type")
        .in("import_id", imports.map((i) => i.id)).gte("holiday_date", from).lte("holiday_date", to),
    ) || []) as any[];
    for (const r of rows) {
      // 同一天有多筆時補班日優先（與資料庫 ga_is_workday 一致）
      if (writable[r.holiday_date] !== "makeup_workday") writable[r.holiday_date] = r.day_type;
    }
  }
  return { publishedYears: imports.map((i) => Number(i.calendar_year)), days };
}

const toTarget = (r: any): RotationTarget => ({
  month: monthOf(r.effective_month), outingDaysPerWeek: r.outing_days_per_week, storesPerDay: r.stores_per_day, minItems: r.min_items,
  dailyMinItems: r.daily_min_items, dailyGoalItems: r.daily_goal_items, closeWorkdays: r.close_workdays, version: r.row_version,
});
const toSession = (r: any): RotationSession => ({
  id: r.id, storeId: r.store_id, planDate: r.plan_date, userId: r.user_id, status: r.status, sameDayAdded: r.is_same_day_added,
  orderNo: r.order_no, totalItems: r.total_items, validItems: r.valid_items, isClosing: r.is_closing, source: r.source,
  startedAt: r.started_at, endedAt: r.ended_at, note: r.note, reason: r.reason, movedTo: r.moved_to, version: r.row_version,
  cycleId: r.cycle_id, slots: [], slotCount: 0, plannedItems: null, importVersion: null,
});
/** 場次補上選好的儲位、目前匯入版本；排定中的場次另算「這些儲位還沒盤的項數」。 */
async function decorateSessions(ctx: Context, sessions: RotationSession[], showProgress: boolean) {
  const ids = sessions.map((s) => s.id);
  const [slots, imports] = await Promise.all([
    allIn(ids, (part) => ctx.admin.from("inventory_rotation_session_slots").select("session_id,location_key").in("session_id", part).order("session_id").order("location_key")),
    allIn(ids, (part) => ctx.admin.from("inventory_rotation_imports").select("session_id,version_no").eq("is_current", true).eq("kind", "initial").in("session_id", part).order("session_id")),
  ]);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  for (const r of slots) byId.get(r.session_id)!.slots.push(r.location_key);
  for (const r of imports) byId.get(r.session_id)!.importVersion = r.version_no;
  for (const s of sessions) s.slotCount = s.slots.length;
  if (!showProgress) return;
  const planned = sessions.filter((s) => s.status === "planned" && s.slotCount);
  const storeIds = Array.from(new Set(planned.map((s) => s.storeId)));
  for (let i = 0; i < storeIds.length; i += 8) {
    await Promise.all(storeIds.slice(i, i + 8).map(async (storeId) => {
      const p = await readRpc(ctx, "store_progress", { p_store_id: storeId });
      if (!p.syncedAt) return; // 沒同步過就估不出項數
      const left = new Map<string, number>(p.locations.map((l: any) => [l.key, l.total - l.done]));
      for (const s of planned) if (s.storeId === storeId) s.plannedItems = s.slots.reduce((sum, k) => sum + (left.get(k) ?? 0), 0);
    }));
  }
}
const toSupport = (r: any): RotationSupportDay => ({
  id: r.id, userId: r.user_id, day: r.day, fraction: Number(r.fraction) as 0.5 | 1, reasonType: r.reason_type, note: r.note,
  status: r.status, decideNote: r.decide_note, version: r.row_version,
});

async function overview(ctx: Context, caps: RotationCaps, url: URL) {
  const month = parseMonth(url.searchParams.get("month"));
  const today = taipeiToday();
  const from = monthStart(month);
  const to = monthEnd(month);
  // 場次、支援日、原因要含整週（頭尾兩週可能跨月）
  const weeks = monthWeeks(month);
  const weekFrom = weeks[0].start;
  const weekTo = weeks[weeks.length - 1].end;
  const me = ctx.user.id;
  // 非主管一律只查自己的列
  const own = <Q extends { eq: (col: string, v: string) => Q }>(q: Q) => (caps.manage ? q : q.eq("user_id", me));

  const [calendar, memberRows, storeRows, assignRows, targetRows, sessionRows, supportRows, noteRows, countedRows, pendingRows, settingRows, milestoneRows, summary] = await Promise.all([
    loadCalendar(ctx, weekFrom, weekTo),
    all(() => own(ctx.admin.from("inventory_rotation_members").select("user_id,is_active,started_on,ended_on,row_version").order("user_id"))),
    all(() => ctx.admin.from("stores").select("id,store_code,store_name,short_name,is_franchise").eq("is_active", true).neq("store_code", HQ_CODE).order("store_code").order("id")),
    // 指派全部回傳（量小）：設定畫面的生效日可以早於所看月份，需要完整區間才能正確預勾與提示
    all(() => own(ctx.admin.from("inventory_rotation_store_assignments").select("id,store_id,user_id,effective_from,effective_to").order("effective_from").order("id"))),
    all(() => ctx.admin.from("inventory_rotation_targets").select("effective_month,outing_days_per_week,stores_per_day,min_items,daily_min_items,daily_goal_items,close_workdays,row_version").order("effective_month")),
    all(() => own(ctx.admin.from("inventory_rotation_sessions").select("*").gte("plan_date", weekFrom).lte("plan_date", weekTo).order("plan_date").order("id"))),
    all(() => own(ctx.admin.from("inventory_rotation_support_days").select("*").gte("day", weekFrom).lte("day", weekTo).order("day").order("id"))),
    all(() => own(ctx.admin.from("inventory_rotation_day_notes").select("user_id,day,reason,row_version").gte("day", weekFrom).lte("day", weekTo).order("day").order("user_id"))),
    // 門市的到店紀錄是全部盤點人員合計（只回日期與次數，不帶人員）
    all(() => ctx.admin.from("inventory_rotation_sessions").select("store_id,plan_date,id").eq("status", "counted").order("plan_date").order("id")),
    // 主管要看到所有月份的待核可支援日
    caps.manage
      ? all(() => ctx.admin.from("inventory_rotation_support_days").select("*").eq("status", "pending").order("day").order("id"))
      : Promise.resolve([] as any[]),
    all(() => ctx.admin.from("inventory_rotation_store_settings").select("store_id,in_scope,note,row_version").order("store_id")),
    all(() => ctx.admin.from("inventory_rotation_milestones").select("month,min_pct,goal_pct,row_version").order("month")),
    readRpc(ctx, "progress_summary") as Promise<(RotationProgress & { storeId: string })[]>,
  ]);

  const lastCounted = new Map<string, string>();
  const countedInMonth = new Map<string, number>();
  for (const r of countedRows) {
    lastCounted.set(r.store_id, r.plan_date); // 已依日期排序，最後一筆最新
    if (monthOf(r.plan_date) === month) countedInMonth.set(r.store_id, (countedInMonth.get(r.store_id) ?? 0) + 1);
  }
  // 責任人以「今天」為準；看過去月份取月底、看未來月份取月初
  const asOf = today < from ? from : today > to ? to : today;
  const owner = new Map<string, string>();
  for (const a of assignRows) if (a.effective_from <= asOf && (!a.effective_to || a.effective_to >= asOf)) owner.set(a.store_id, a.user_id);

  // 門市清單要顯示負責人姓名：非主管上面只查了自己的指派，這裡另查全部
  const ownerNames = new Map<string, string>();
  if (caps.plan || caps.import || caps.manage) {
    const rows = caps.manage ? assignRows : await all(() => ctx.admin.from("inventory_rotation_store_assignments").select("id,store_id,user_id,effective_from,effective_to").order("id"));
    const current = rows.filter((a) => a.effective_from <= asOf && (!a.effective_to || a.effective_to >= asOf));
    const people = await profilesByIds(ctx, current.map((a) => a.user_id));
    for (const a of current) ownerNames.set(a.store_id, people.get(a.user_id)?.name ?? "未提供姓名");
  }

  const names = await profilesByIds(ctx, memberRows.map((m) => m.user_id));
  const members: RotationMember[] = memberRows.map((m) => ({
    userId: m.user_id, name: names.get(m.user_id)?.name ?? "未提供姓名", employeeCode: names.get(m.user_id)?.employeeCode ?? null,
    isActive: m.is_active, startedOn: m.started_on, endedOn: m.ended_on, version: m.row_version,
  }));
  const settings = new Map<string, any>(settingRows.map((s) => [s.store_id, s]));
  const progress = new Map(summary.map(({ storeId, ...p }) => [storeId, p]));
  // 門市進度與到店紀錄只給排程、匯入與主管（只看 KPI 的人拿不到別人的到店日）
  const showProgress = caps.plan || caps.import || caps.manage;
  const stores: RotationStore[] = storeRows.map((s) => ({
    inScope: !!settings.get(s.id)?.in_scope, scopeNote: settings.get(s.id)?.note ?? null, scopeVersion: settings.get(s.id)?.row_version ?? null,
    progress: showProgress ? progress.get(s.id) ?? null : null,
    id: s.id, code: s.store_code, name: s.short_name || s.store_name, isFranchise: !!s.is_franchise,
    ownerId: owner.get(s.id) ?? null, ownerName: ownerNames.get(s.id) ?? null, lastCountedOn: showProgress ? lastCounted.get(s.id) ?? null : null, countedThisMonth: showProgress ? countedInMonth.get(s.id) ?? 0 : 0,
  }));
  const assignments: RotationAssignment[] = assignRows.map((a) => ({ id: a.id, storeId: a.store_id, userId: a.user_id, from: a.effective_from, to: a.effective_to }));
  const targets = targetRows.map(toTarget);
  const target = pickTarget(targets, month);
  const sessions = sessionRows.map(toSession);
  await decorateSessions(ctx, sessions, showProgress);
  const supportDays = supportRows.map(toSupport);
  const dayNotes: RotationDayNote[] = noteRows.map((n) => ({ userId: n.user_id, day: n.day, reason: n.reason, version: n.row_version }));

  const milestones: RotationMilestone[] = milestoneRows.map((m) => ({ month: monthOf(m.month), minPct: Number(m.min_pct), goalPct: Number(m.goal_pct), version: m.row_version }));
  const synced = summary.map((p) => p.syncedAt).filter(Boolean).sort((a, b) => Date.parse(a!) - Date.parse(b!));

  const out: RotationOverview = {
    caps, meId: me, today, month, calendarReady: calendarYearReady(calendar, Number(month.slice(0, 4))),
    workdays: monthWorkdays(calendar, month), weeks, members, stores, assignments, target, targets, milestones,
    syncedAt: { oldest: synced[0] ?? null, newest: synced[synced.length - 1] ?? null }, sessions, supportDays, dayNotes,
  };
  if (caps.manage) out.pendingSupport = pendingRows.map(toSupport);
  if (caps.kpiOwn || caps.manage) {
    // 這幾週在任（啟用且期間有交集）或有場次的人
    const withSessions = new Set(sessions.map((s) => s.userId));
    // 沒有歷史快照，完成率一律是「目前」的數字，所以只有查當月才拿里程碑判斷是否達標
    const milestone = month === monthOf(today) ? milestones.find((m) => m.month === month) ?? null : null;
    out.companyCoverage = coverageKpi(summary, milestone);
    out.kpi = members
      .filter((m) => withSessions.has(m.userId) || (m.isActive && m.startedOn <= weekTo && (!m.endedOn || m.endedOn >= weekFrom)))
      .map((m) => computeMemberKpi(
        { userId: m.userId, month, today, calendar, targets, sessions, supportDays, dayNotes },
        coverageKpi(summary.filter((p) => owner.get(p.storeId) === m.userId), milestone),
      ));
  }
  return respond(out);
}

async function candidates(ctx: Context, url: URL) {
  const q = parseCandidateQuery(url.searchParams.get("q"));
  const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
  const query = () => ctx.admin.from("profiles").select("id,full_name,employee_code");
  const found = q
    ? await Promise.all([
        query().ilike("full_name", pattern).order("full_name").limit(20),
        query().ilike("employee_code", pattern).order("employee_code").limit(20),
      ])
    : [await query().not("employee_code", "is", null).order("employee_code").limit(20)];
  const map = new Map<string, { userId: string; name: string; employeeCode: string | null }>();
  for (const result of found)
    for (const p of (checked(result) || []) as any[]) map.set(p.id, { userId: p.id, name: p.full_name || "未提供姓名", employeeCode: p.employee_code ?? null });
  return respond({ items: Array.from(map.values()).slice(0, 20) });
}

const saved = (data: Record<string, unknown>) => respond({ success: true, ...data });

async function putAssignments(ctx: Context, raw: unknown) {
  const b = parseAssignmentsBody(raw);
  const r = await rpc(ctx, "assign_stores", { p_user_id: b.userId, p_store_ids: b.storeIds, p_effective_from: b.effectiveFrom, p_confirm: b.confirm });
  if (!r.needsConfirm) return saved(r);
  const conflicts = (r.conflicts || []) as { storeId: string; userId: string; from: string; to: string | null }[];
  const names = await profilesByIds(ctx, conflicts.map((c) => c.userId));
  const stores = (checked(await ctx.admin.from("stores").select("id,store_name,short_name").in("id", conflicts.map((c) => c.storeId))) || []) as any[];
  const storeNames = new Map<string, string>(stores.map((s) => [s.id, s.short_name || s.store_name]));
  return respond(
    {
      error: "部分門市已由其他盤點人員負責，請確認後再儲存",
      needsConfirm: true,
      conflicts: conflicts.map((c) => ({ ...c, storeName: storeNames.get(c.storeId) ?? null, userName: names.get(c.userId)?.name ?? null })),
    },
    409,
  );
}

/** 支援日只能登記工作天（資料庫也擋一次）。 */
async function postSupport(ctx: Context, raw: unknown) {
  const b = parseSupportCreateBody(raw);
  if (!isWorkday(await loadCalendar(ctx, b.day, b.day), b.day)) throw new RotationHttpError(400, "支援日只能登記工作天");
  return saved(await rpc(ctx, "support_save", { p_user_id: b.userId, p_day: b.day, p_fraction: b.fraction, p_reason_type: b.reasonType, p_note: b.note }));
}

async function patchSession(ctx: Context, id: string, raw: unknown) {
  const b = parseSessionActionBody(raw);
  let data: Record<string, unknown>;
  if (b.action === "move") data = { plan_date: b.planDate, reason: b.reason };
  else if (b.action === "cancel") data = { reason: b.reason };
  else if (b.action === "closing") data = { is_closing: b.isClosing, reason: b.reason };
  else {
    // 沒帶時區的時間視為台北時間
    const at = (v: string | null) => (v && !/(Z|[+-]\d{2}:?\d{2})$/i.test(v) ? `${v}+08:00` : v);
    data = {
      order_no: b.orderNo, total_items: b.totalItems, valid_items: b.validItems, is_closing: b.isClosing,
      started_at: at(b.startedAt), ended_at: at(b.endedAt), reason: b.reason,
    };
    // 資料庫看到 note 鍵就覆寫，所以沒送 note 時不帶（保留原備註）
    if ((raw as Record<string, unknown>).note !== undefined) data.note = b.note;
  }
  return saved(await rpc(ctx, "session_change", { p_id: id, p_action: b.action, p_version: b.version, p_data: data }));
}

async function write(ctx: Context, caps: RotationCaps, method: string, path: string[], request: Request) {
  const [head, id] = path;
  if (path.length === 1) {
    const key = `${method} ${head}`;
    if (key === "PUT members") {
      need(caps.manage);
      const b = parseMemberBody(await readJson(request));
      return saved(await rpc(ctx, "member_save", { p_user_id: b.userId, p_is_active: b.isActive, p_started_on: b.startedOn, p_ended_on: b.endedOn, p_version: b.version }));
    }
    if (key === "PUT assignments") {
      need(caps.manage);
      return putAssignments(ctx, await readJson(request));
    }
    if (key === "PUT targets") {
      need(caps.manage);
      const b = parseTargetBody(await readJson(request));
      return saved(await rpc(ctx, "target_save", {
        p_month: monthStart(b.month), p_outing_days_per_week: b.outingDaysPerWeek, p_stores_per_day: b.storesPerDay, p_min_items: b.minItems,
        p_daily_min_items: b.dailyMinItems, p_daily_goal_items: b.dailyGoalItems, p_close_workdays: b.closeWorkdays, p_version: b.version,
      }));
    }
    if (key === "PUT milestones") {
      need(caps.manage);
      const b = parseMilestoneBody(await readJson(request));
      return saved(await rpc(ctx, "milestone_save", { p_month: monthStart(b.month), p_min: b.minPct, p_goal: b.goalPct, p_version: b.version }));
    }
    if (key === "POST support-days") {
      need(caps.kpiOwn);
      return postSupport(ctx, await readJson(request));
    }
    if (key === "POST sessions") {
      need(caps.plan);
      const b = parseSessionCreateBody(await readJson(request));
      return saved(await rpc(ctx, "session_create", { p_user_id: b.userId, p_store_id: b.storeId, p_plan_date: b.planDate, p_note: b.note }));
    }
    if (key === "PUT day-notes") {
      need(caps.plan || caps.kpiOwn);
      const b = parseDayNoteBody(await readJson(request));
      return saved(await rpc(ctx, "day_note_save", { p_user_id: b.userId, p_day: b.day, p_reason: b.reason, p_version: b.version }));
    }
  }
  const action = path.slice(2).join("/");
  if (head === "stores" && path.length === 3) return writeStore(ctx, caps, id, `${method} ${action}`, request);
  if (head === "sessions" && `${method} ${action}` === "POST import/preview") return previewImport(ctx, caps, id, request);
  if (head === "sessions" && `${method} ${action}` === "POST import") return commitImport(ctx, caps, id, request);
  if (head === "sessions" && `${method} ${action}` === "POST import/void") return voidImport(ctx, caps, id, request);
  if (head === "sessions" && `${method} ${action}` === "PUT slots") {
    need(caps.plan);
    if (!uuid(id)) throw new WorkspaceError(404, "找不到這筆資料，請重新整理");
    const b = parseSlotsBody(await readJson(request));
    return saved(await rpc(ctx, "slots_save", { p_session_id: id, p_keys: b.keys, p_version: b.version }));
  }
  if (method === "PATCH" && path.length === 2 && (head === "support-days" || head === "sessions")) {
    need(head === "sessions" ? caps.plan : caps.kpiOwn);
    if (!uuid(id)) throw new WorkspaceError(404, "找不到這筆資料，請重新整理");
    if (head === "sessions") return patchSession(ctx, id, await readJson(request));
    const b = parseSupportActionBody(await readJson(request));
    return saved(await rpc(ctx, "support_decide", { p_id: id, p_action: b.action, p_note: b.note, p_version: b.version }));
  }
  throw new WorkspaceError(404, "找不到此操作");
}

async function run(request: NextRequest, path: string[], method: string) {
  try {
    if (method !== "GET") checkOrigin(request);
    const ctx = await context({ profile: false });
    const caps = rotationCaps(ctx.permissions);
    need(hasRotationAccess(caps), "沒有盤點輪盤的權限");
    if (method !== "GET") return await write(ctx, caps, method, path, request);
    const url = new URL(request.url);
    if (path.length === 0) return await overview(ctx, caps, url);
    if (path.length === 1 && path[0] === "candidates") {
      need(caps.manage);
      return await candidates(ctx, url);
    }
    if (path.length === 3 && path[0] === "stores") return await getStore(ctx, caps, path[1], path[2], url);
    if (path.length === 3 && path[0] === "sessions" && path[2] === "import") return await getImport(ctx, caps, path[1]);
    throw new WorkspaceError(404, "找不到此操作");
  } catch (e) {
    if (e instanceof RotationHttpError) return failed(new WorkspaceError(e.status, e.message));
    return failed(e);
  }
}
type C = { params: { path?: string[] } };
export const GET = (r: NextRequest, c: C) => run(r, c.params.path || [], "GET");
export const POST = (r: NextRequest, c: C) => run(r, c.params.path || [], "POST");
export const PUT = (r: NextRequest, c: C) => run(r, c.params.path || [], "PUT");
export const PATCH = (r: NextRequest, c: C) => run(r, c.params.path || [], "PATCH");
