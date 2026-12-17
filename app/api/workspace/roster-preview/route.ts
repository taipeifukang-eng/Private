import { checked, checkOrigin, context, failed, respond, uuid, WorkspaceError } from "@/lib/workspace/server";
import {
  addMonths,
  buildDiffsByStore,
  buildStoreDiff,
  hqRosterForMonth,
  isMonth,
  monthLast,
  previewMonths,
  summarizeStores,
  taipeiToday,
  type HqMaster,
  type Movement,
} from "@/lib/workspace/roster-preview";
export const dynamic = "force-dynamic";
export const maxDuration = 120;
// 員工管理「名單預覽」：權限 employees.roster_preview（管理員亦可，店長不開放）；資料庫函式只開給 service role，權限在這裡檢查。
// 預覽不會存任何資料（資料庫函式跑完整筆復原）。規格：docs/vue-workspace/parity-plan/roster-preview-spec.md
const canPreview = (ctx: any) => !!(ctx.isAdmin || ctx.has("employees.roster_preview"));
const HQ_CODE = "0000";
const PAGE = 500;

// 資料庫回的是台北時間 'YYYY-MM-DD HH24:MI:SS'（不帶時區），補成 +08:00 的 ISO 字串，Safari 才不會 Invalid Date。
function taipeiIso(v: unknown): string {
  const m = typeof v === "string" ? v.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/) : null;
  if (m && !/(Z|[+-]\d{2}:?\d{2})$/.test(String(v))) return `${m[1]}T${m[2]}+08:00`;
  const d = new Date(String(v || ""));
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}
function previewError(message: string | undefined) {
  const text = String(message || "");
  if (text.includes("WORKSPACE_TOO_EARLY")) return new WorkspaceError(409, "這個月份的名單要到次月 1 號（台北時間）之後才能建立");
  if (text.includes("WORKSPACE_BUSY")) return new WorkspaceError(409, "這個月份有人正在執行初始化或重算，請稍後再試");
  if (text.includes("WORKSPACE_INVALID")) return new WorkspaceError(400, "月份格式不正確");
  if (text.includes("WORKSPACE_NOT_FOUND")) return new WorkspaceError(404, "找不到指定的門市");
  console.error("[workspace/roster-preview] rpc failed:", text);
  return new WorkspaceError(503, "名單預覽暫時無法使用，請稍後重試");
}
async function all(query: () => any) {
  const out: any[] = [];
  for (let start = 0; ; start += PAGE) {
    const rows = checked(await query().range(start, start + PAGE - 1)) as any[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
const chunks = <T,>(list: T[], n: number) => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
};

// 在職、非 0000 門市，以及可預覽月份（各門市最新名單月份的眾數 L，可預覽 L+1、L+2）。
async function loadBase(ctx: any) {
  const stores = (checked(await ctx.admin.from("stores").select("id,store_code,store_name,short_name").eq("is_active", true).order("store_code")) || []) as any[];
  const hq = stores.find((s) => s.store_code === HQ_CODE) || null;
  const real = stores.filter((s) => s.store_code !== HQ_CODE);
  const today = taipeiToday();
  const ids = new Set(real.map((s) => s.id));
  // 只看最近 6 個月：最新月份比這更舊的門市不影響眾數
  const since = addMonths(today.slice(0, 7), -6);
  const rows = await all(() => ctx.admin.from("monthly_staff_status").select("store_id,year_month").gte("year_month", since).order("year_month", { ascending: false }).order("id"));
  const latest = new Map<string, string>();
  for (const r of rows) if (ids.has(r.store_id) && !latest.has(r.store_id)) latest.set(r.store_id, r.year_month);
  const months = previewMonths(Array.from(latest.values()), today);
  return { stores: real, hq, today, months };
}

export async function GET() {
  try {
    const ctx = await context({ profile: false });
    if (!canPreview(ctx)) throw new WorkspaceError(403, "沒有名單預覽的權限");
    const { stores, hq, today, months } = await loadBase(ctx);
    // 總部部門：主檔總部人員目前掛的單位
    const hqMasters = await loadHqMasters(ctx, hq?.id || null);
    const departments = Array.from(new Set(hqMasters.map((m) => m.department || "").filter(Boolean))).sort();
    return respond({
      today,
      base: months.base,
      months: months.months,
      stores: stores.map((s) => ({ id: s.id, store_code: s.store_code, store_name: s.store_name })),
      hq_store: hq ? { id: hq.id, store_code: hq.store_code, store_name: hq.store_name } : null,
      departments,
    });
  } catch (e) {
    return failed(e);
  }
}

async function orgUnitNames(ctx: any, masters: any[]) {
  const unitIds = Array.from(new Set(masters.map((m) => m.org_unit_id).filter(Boolean)));
  const names = new Map<string, string>();
  for (const part of chunks(unitIds, 200)) {
    const rows = (checked(await ctx.admin.from("organization_units").select("id,name").in("id", part)) || []) as any[];
    for (const u of rows) names.set(u.id, u.name);
  }
  return names;
}
const MASTER_COLS = "employee_code,employee_name,current_position,staff_type,store_id,start_date,is_active,org_unit_id";
async function loadHqMasters(ctx: any, hqId: string | null, extraCodes: string[] = []): Promise<HqMaster[]> {
  const byCode = new Map<string, any>();
  const add = (rows: any[]) => rows.forEach((r) => byCode.set(String(r.employee_code).trim().toUpperCase(), r));
  add(await all(() => ctx.admin.from("store_employees").select(MASTER_COLS).eq("staff_type", "hq").order("id")));
  if (hqId) add(await all(() => ctx.admin.from("store_employees").select(MASTER_COLS).eq("store_id", hqId).order("id")));
  const missing = extraCodes.filter((c) => !byCode.has(c));
  for (const part of chunks(missing, 100)) add(await all(() => ctx.admin.from("store_employees").select(MASTER_COLS).in("employee_code", part).order("id")));
  const names = await orgUnitNames(ctx, Array.from(byCode.values()));
  return Array.from(byCode.entries()).map(([code, m]) => ({
    employee_code: code,
    employee_name: m.employee_name,
    current_position: m.current_position,
    staff_type: m.staff_type,
    store_id: m.store_id,
    start_date: m.start_date,
    is_active: m.is_active,
    department: m.org_unit_id ? names.get(m.org_unit_id) || "" : "",
  }));
}

const MOVE_COLS = "id,employee_code,employee_name,movement_type,movement_date,store_id,old_value,new_value,notes,created_at";
const HQ_TYPES = ["onboarding", "resignation", "leave_without_pay", "return_to_work", "store_transfer"];
async function runHq(ctx: any, month: string, hq: any) {
  if (!hq) throw new WorkspaceError(404, "找不到總部（0000）門市");
  const last = monthLast(month);
  // 先找出進過總部的人，再抓這些人（加上主檔總部人員）的完整異動時間軸
  const intoHq = await all(() =>
    ctx.admin.from("employee_movement_history").select("employee_code").eq("store_id", hq.id).in("movement_type", HQ_TYPES).lte("movement_date", last).order("id"),
  );
  const extra = Array.from(new Set(intoHq.map((r: any) => String(r.employee_code || "").trim().toUpperCase()).filter(Boolean))) as string[];
  const masters = await loadHqMasters(ctx, hq.id, extra);
  const codes = Array.from(new Set([...masters.map((m) => m.employee_code), ...extra]));
  const movements: Movement[] = [];
  for (const part of chunks(codes, 100))
    movements.push(
      ...((await all(() =>
        ctx.admin.from("employee_movement_history").select(MOVE_COLS).in("employee_code", part).lte("movement_date", last).order("movement_date").order("created_at").order("id"),
      )) as Movement[]),
    );
  const prevMonth = addMonths(month, -1);
  const rows = hqRosterForMonth(masters, movements, month, hq.id, hq.store_name);
  const prev = hqRosterForMonth(masters, movements, prevMonth, hq.id, hq.store_name);
  const diff = buildStoreDiff(prev, rows, movements, { month, storeId: hq.id, hq: true });
  return {
    scope: "hq",
    month,
    prev_month: prevMonth,
    generated_at: new Date().toISOString(), // 國際標準時間（含 Z），畫面再轉台北時間
    hq_store: { id: hq.id, store_code: hq.store_code, store_name: hq.store_name },
    rows: diff,
    departments: Array.from(new Set(diff.map((r: any) => r.department || "").filter(Boolean))).sort(),
  };
}

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const ctx = await context({ profile: false });
    if (!canPreview(ctx)) throw new WorkspaceError(403, "沒有名單預覽的權限");
    let body: any;
    try {
      body = await request.json();
    } catch {
      throw new WorkspaceError(400, "資料格式不正確");
    }
    if (body?.action !== "run") throw new WorkspaceError(400, "不支援的操作");
    const scope = body.scope;
    if (scope !== "store" && scope !== "hq") throw new WorkspaceError(400, "範圍只能是門市或總部");
    const month = body.month;
    if (!isMonth(month)) throw new WorkspaceError(400, "月份格式不正確");
    const store = body.store == null || body.store === "" ? null : body.store;
    if (store !== null && !uuid(store)) throw new WorkspaceError(400, "門市格式不正確");
    const base = await loadBase(ctx);
    const target = base.months.months.find((m) => m.month === month);
    if (!target) throw new WorkspaceError(400, "這個月份不在可預覽範圍內，請重新整理頁面");
    if (scope === "hq") return respond({ success: true, ...(await runHq(ctx, month, base.hq)) });
    if (store !== null && !base.stores.some((s) => s.id === store)) throw new WorkspaceError(404, "找不到指定的門市");
    const res = await ctx.admin.rpc("workspace_roster_preview_month", { p_actor: ctx.user.id, p_month: month, p_store: store, p_chain: target.chain });
    if (res.error) throw previewError(res.error.message);
    const data = res.data as any;
    const initStores = (data?.init?.stores || []) as any[];
    const diffs = buildDiffsByStore({ month, rows: data.rows || [], prev_rows: data.prev_rows || [], movements: data.movements || [] }, initStores);
    return respond({
      success: true,
      scope: "store",
      month: data.month || month,
      prev_month: data.prev_month || addMonths(month, -1),
      chained: !!data.chained,
      generated_at: taipeiIso(data.generated_at),
      init: { summary: data.init?.summary || null, stores: initStores, inactive_stores: data.init?.inactive_stores || [] },
      chain_summary: data.chain_summary || null,
      summary: summarizeStores(initStores, diffs),
      diffs,
    });
  } catch (e) {
    return failed(e);
  }
}
