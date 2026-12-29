import { checked, checkOrigin, context, failed, respond, uuid, WorkspaceError } from "@/lib/workspace/server";
import {
  addMonths,
  buildDiffsByStore,
  buildStoreDiff,
  hqRosterForMonth,
  isMonth,
  monthLast,
  previewMonths,
  ROSTER_PREVIEW_MAX_STORES,
  shapeBatchPayload,
  taipeiToday,
  validateSeed,
  type HqMaster,
  type Movement,
} from "@/lib/workspace/roster-preview";
import {
  buildSection,
  candidateMonths,
  listMonths,
  sortSections,
  startDates,
  type ListSection,
  type ListSourceRow,
  type ListStore,
} from "@/lib/workspace/store-roster-list";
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
  if (text.includes("WORKSPACE_INVALID:STORES")) return new WorkspaceError(400, `一批門市數必須是 1～${ROSTER_PREVIEW_MAX_STORES}`);
  if (text.includes("WORKSPACE_INVALID:SEED")) return new WorkspaceError(400, "種子列格式或月份不正確");
  if (text.includes("WORKSPACE_INVALID")) return new WorkspaceError(400, "月份格式不正確");
  if (text.includes("WORKSPACE_NOT_FOUND")) return new WorkspaceError(404, "找不到指定的門市");
  if (/statement timeout|canceling statement/i.test(text)) return new WorkspaceError(503, "這一批門市計算逾時，請按「重試失敗的門市」");
  if (/out of shared memory|max_locks_per_transaction/i.test(text)) return new WorkspaceError(503, "資料庫暫時資源不足（鎖空間），這一批門市先標為失敗，請按「重試失敗的門市」");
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
const MASTER_COLS = "employee_code,employee_name,current_position,staff_type,store_id,start_date,is_active,org_unit_id,employment_type,is_pharmacist";
async function loadHqMasters(ctx: any, hqId: string | null, extraCodes: string[] = []): Promise<(HqMaster & { employment_type?: string | null; is_pharmacist?: boolean | null })[]> {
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
    employment_type: m.employment_type,
    is_pharmacist: m.is_pharmacist,
    department: m.org_unit_id ? names.get(m.org_unit_id) || "" : "",
  }));
}

const MOVE_COLS = "id,employee_code,employee_name,movement_type,movement_date,store_id,old_value,new_value,notes,created_at";
const HQ_TYPES = ["onboarding", "resignation", "leave_without_pay", "return_to_work", "store_transfer"];
async function loadHqData(ctx: any, month: string, hq: any) {
  const last = monthLast(month);
  // 先找出進過總部的人，再抓這些人（加上主檔總部人員）的完整異動時間軸
  const intoHq = await all(() =>
    ctx.admin.from("employee_movement_history").select("employee_code").eq("store_id", hq.id).in("movement_type", HQ_TYPES).lte("movement_date", last).order("id"),
  );
  // 經組織單位入職的人 store_id 是空的，上面抓不到（之後調到門市、主檔不再是總部時，過去月份仍要看得到）
  const orgIn = await all(() =>
    ctx.admin.from("employee_movement_history").select("employee_code").is("store_id", null).eq("movement_type", "onboarding").like("notes", "%任職組織%").lte("movement_date", last).order("id"),
  );
  const extra = Array.from(new Set([...intoHq, ...orgIn].map((r: any) => String(r.employee_code || "").trim().toUpperCase()).filter(Boolean))) as string[];
  const masters = await loadHqMasters(ctx, hq.id, extra);
  const codes = Array.from(new Set([...masters.map((m) => m.employee_code), ...extra]));
  const movements: Movement[] = [];
  for (const part of chunks(codes, 100))
    movements.push(
      ...((await all(() =>
        ctx.admin.from("employee_movement_history").select(MOVE_COLS).in("employee_code", part).lte("movement_date", last).order("movement_date").order("created_at").order("id"),
      )) as Movement[]),
    );
  return { masters, movements };
}
async function runHq(ctx: any, month: string, hq: any) {
  if (!hq) throw new WorkspaceError(404, "找不到總部（0000）門市");
  const { masters, movements } = await loadHqData(ctx, month, hq);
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

// ---------------------------------------------------------------- 門市人員列表（規格 store-roster-list-spec.md，只讀）
const ROSTER_COLS = "id,store_id,employee_code,employee_name,position,employment_type,is_pharmacist,newbie_level,monthly_status";
const LIST_MAX_ROWS = 4000;

async function loadListMonths(ctx: any, base: Awaited<ReturnType<typeof loadBase>>) {
  const L = base.months.base;
  if (!L) return [];
  const withData = await Promise.all(
    candidateMonths(L).map(async (m) => {
      const res = await ctx.admin.from("monthly_staff_status").select("id", { count: "exact", head: true }).eq("year_month", m);
      checked(res);
      return res.count ? m : "";
    }),
  );
  return listMonths(withData.filter(Boolean), L, base.months.months.map((m) => m.month));
}
// 預覽月份的名單由前端用既有分批預覽算好後帶回來，這裡只驗形狀並補主檔與異動。
function previewRows(input: unknown): ListSourceRow[] {
  if (!Array.isArray(input) || input.length > LIST_MAX_ROWS) throw new WorkspaceError(400, "名單列格式不正確");
  return input.map((r: any) => {
    if (!r || typeof r.store_id !== "string" || !uuid(r.store_id) || typeof r.employee_code !== "string" || !r.employee_code.trim()) throw new WorkspaceError(400, "名單列格式不正確");
    const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 100) : null);
    return {
      store_id: r.store_id,
      employee_code: r.employee_code.trim().slice(0, 30),
      employee_name: text(r.employee_name),
      position: text(r.position),
      employment_type: text(r.employment_type),
      is_pharmacist: r.is_pharmacist === true,
      newbie_level: text(r.newbie_level),
      monthly_status: text(r.monthly_status),
    };
  });
}
async function storeList(ctx: any, body: any) {
  const month = body.month;
  if (!isMonth(month)) throw new WorkspaceError(400, "月份格式不正確");
  const base = await loadBase(ctx);
  const picked = (await loadListMonths(ctx, base)).find((m) => m.month === month);
  if (!picked) throw new WorkspaceError(400, "這個月份不在可查詢範圍內，請重新整理頁面");
  const only = body.store || null;
  if (only !== null && (typeof only !== "string" || !uuid(only))) throw new WorkspaceError(400, "門市格式不正確");
  const hq = base.hq as ListStore | null;
  const wantHq = !!hq && (only === null || only === hq.id);

  let source: ListSourceRow[];
  if (picked.initialized) {
    source = await all(() => {
      const q = ctx.admin.from("monthly_staff_status").select(ROSTER_COLS).eq("year_month", month);
      return (only ? q.eq("store_id", only) : q).order("id");
    });
  } else {
    source = previewRows(body.rows);
    if (only) source = source.filter((r) => r.store_id === only);
    if (hq) source = source.filter((r) => r.store_id !== hq.id);
  }
  const byStore = new Map<string, ListSourceRow[]>();
  for (const r of source) {
    const arr = byStore.get(String(r.store_id));
    if (arr) arr.push(r);
    else byStore.set(String(r.store_id), [r]);
  }
  // 營業中的門市（沒有人也列出）；已初始化月份另加當月有名單但現在已停用的門市
  let stores = base.stores as ListStore[];
  const known = new Set([...stores.map((s) => s.id), hq?.id]);
  const closed = Array.from(byStore.keys()).filter((id) => !known.has(id));
  if (closed.length && picked.initialized) stores = stores.concat((checked(await ctx.admin.from("stores").select("id,store_code,store_name,short_name").in("id", closed)) || []) as ListStore[]);
  if (only) stores = stores.filter((s) => s.id === only);

  // 總部：已初始化且 0000 有正式名單就讀名單，否則推算
  let hqRows = wantHq ? byStore.get(hq!.id) || [] : [];
  let estimated = false;
  let hqMovements: Movement[] = [];
  if (wantHq && !hqRows.length) {
    const data = await loadHqData(ctx, month, hq);
    hqMovements = data.movements;
    const masters = new Map(data.masters.map((m) => [m.employee_code, m]));
    hqRows = hqRosterForMonth(data.masters, data.movements, month, hq!.id, hq!.store_name).map((r) => ({
      ...r,
      employment_type: masters.get(r.employee_code)?.employment_type ?? null,
      is_pharmacist: !!masters.get(r.employee_code)?.is_pharmacist,
    }));
    estimated = true;
  }

  const people = [...stores.flatMap((s) => byStore.get(s.id) || []), ...hqRows];
  const codes = Array.from(new Set(people.map((r) => String(r.employee_code || "").trim().toUpperCase()).filter(Boolean)));
  const masters: any[] = [];
  const movements: Movement[] = [];
  for (const part of chunks(codes, 100)) {
    masters.push(...(await all(() => ctx.admin.from("store_employees").select("id,employee_code,start_date,is_active,created_at").in("employee_code", part).order("id"))));
    movements.push(
      ...((await all(() =>
        ctx.admin.from("employee_movement_history").select(MOVE_COLS).in("employee_code", part).gte("movement_date", `${month}-01`).lte("movement_date", monthLast(month)).order("id"),
      )) as Movement[]),
    );
  }
  // 推算總部時抓過的異動時間軸可能含本次沒抓到的員編寫法，合併後依 id 去重
  const moves = Array.from(new Map([...hqMovements, ...movements].map((m) => [m.id, m])).values());
  const starts = startDates(masters);
  const sections: ListSection[] = stores.map((s) => buildSection(s, byStore.get(s.id) || [], { month, movements: moves, starts }));
  if (wantHq) sections.push(buildSection(hq!, hqRows, { month, movements: moves, starts, hq: true, estimated }));
  return { month, initialized: picked.initialized, sections: sortSections(sections) };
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
    if (body?.action === "store_list_months") {
      const base = await loadBase(ctx);
      const stores = [...base.stores, ...(base.hq ? [base.hq] : [])].map((s: any) => ({ id: s.id, store_code: s.store_code, store_name: s.store_name, short_name: s.short_name }));
      return respond({ success: true, base: base.months.base, months: await loadListMonths(ctx, base), stores });
    }
    if (body?.action === "store_list") return respond({ success: true, ...(await storeList(ctx, body)) });
    if (body?.action !== "run" && body?.action !== "run_batch") throw new WorkspaceError(400, "不支援的操作");
    const month = body.month;
    if (!isMonth(month)) throw new WorkspaceError(400, "月份格式不正確");
    if (body.action === "run") {
      // 總部走這裡（不呼叫資料庫預覽函式）；門市一律用 run_batch 分批做（一次全做會超過資料庫 8 秒上限）
      if (body.scope !== "hq") throw new WorkspaceError(400, "門市預覽請用分批執行（run_batch）");
      const base = await loadBase(ctx);
      if (!base.months.months.some((m) => m.month === month)) throw new WorkspaceError(400, "這個月份不在可預覽範圍內，請重新整理頁面");
      return respond({ success: true, ...(await runHq(ctx, month, base.hq)) });
    }
    // run_batch：一批 1～ROSTER_PREVIEW_MAX_STORES 家在職非總部門市，依傳入順序逐店初始化後整筆復原。
    // 不在每批重跑 loadBase（全表掃描最近 6 個月名單，一輪十幾批會白白重複，也怕跑到一半基準月移動讓後面的批次 400）：
    // 前端帶它開始時的基準月 L，這裡只檢查 L 合理，月份必須是 L+1 或 L+2；門市是否在職非 0000 由資料庫函式檢查（不合格回 404）。
    const L = body.base;
    if (!isMonth(L)) throw new WorkspaceError(400, "基準月格式不正確");
    const thisMonth = taipeiToday().slice(0, 7);
    if (L < addMonths(thisMonth, -6) || L > addMonths(thisMonth, 2)) throw new WorkspaceError(400, "基準月不在合理範圍內，請重新整理頁面");
    const isL1 = month === addMonths(L, 1);
    const isL2 = month === addMonths(L, 2);
    if (!isL1 && !isL2) throw new WorkspaceError(400, "這個月份不在可預覽範圍內，請重新整理頁面");
    const stores = body.stores;
    if (!Array.isArray(stores) || stores.length < 1 || stores.length > ROSTER_PREVIEW_MAX_STORES) throw new WorkspaceError(400, `一批門市數必須是 1～${ROSTER_PREVIEW_MAX_STORES}`);
    if (!stores.every((s: unknown) => typeof s === "string" && uuid(s)) || new Set(stores).size !== stores.length) throw new WorkspaceError(400, "門市格式不正確");
    let seed: any[] | null = null;
    if (isL2) {
      // 兩個月模式的第二個月一定要帶種子列（空陣列可以，代表上個月全部門市都沒有列）
      if (body.seed == null) throw new WorkspaceError(400, "兩個月模式的第二個月必須帶種子列");
      const bad = validateSeed(body.seed, month);
      if (bad) throw new WorkspaceError(400, bad);
      seed = body.seed;
    } else if (body.seed != null) throw new WorkspaceError(400, "只有兩個月模式的第二個月可以帶種子列");
    // 完整列只在兩個月模式的第一階段月份（L+1）有用
    if (body.full_rows === true && !isL1) throw new WorkspaceError(400, "只有兩個月模式的第一階段月份可以要求完整列");
    const fullRows = body.full_rows === true;
    const res = await ctx.admin.rpc("workspace_roster_preview_batch", { p_actor: ctx.user.id, p_month: month, p_stores: stores, p_seed: seed, p_full_rows: fullRows });
    if (res.error) throw previewError(res.error.message);
    const data = res.data as any;
    return respond({ success: true, ...shapeBatchPayload(data, month, taipeiIso(data?.generated_at), fullRows) });
  } catch (e) {
    return failed(e);
  }
}
