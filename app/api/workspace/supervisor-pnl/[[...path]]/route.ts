import { NextRequest } from "next/server";
import { checked, checkOrigin, context, failed, respond, uuid, WorkspaceError } from "@/lib/workspace/server";
import { supervisorPnlCaps } from "@/lib/workspace/supervisor-pnl/access";
import {
  parseAliasBody, parseHqBody, parseLockBody, parseSaveBody, parseSupBody, parseTemplateBody, parseUnlockBody, parseYear,
  pickSupervisors, PnlHttpError, rpcError, templateFromDb,
} from "@/lib/workspace/supervisor-pnl/api-rules";
import { buildLockSnapshot, normalizeTemplate } from "@/lib/workspace/supervisor-pnl/calc";
import type { StoreMonthRow } from "@/lib/workspace/supervisor-pnl/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 各督導損益表（規格 docs/vue-workspace/parity-plan/supervisor-pnl-spec.md 第 6 節）。路徑：
//   GET  ?year=2027          整年資料（view）
//   GET  /uploads/:id        單次上傳（含解析結果，view）
//   GET  /locks/:id          單次鎖定／解鎖紀錄（含快照，view）
//   POST /hq  POST /sup  PUT /save  PUT /template  POST /lock  POST /unlock  POST /alias   （manage）
// 權限用資料庫語意：只認角色權限集合，管理員沒勾碼一樣 403；manage 含 view。資料庫函式只開給 service role。
const HQ_CODE = "0000";
const PAGE = 500;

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
async function readJson(request: Request) {
  try {
    return await request.json();
  } catch {
    throw new PnlHttpError(400, "資料格式不正確");
  }
}
function caps(ctx: any, need: "view" | "manage") {
  const c = supervisorPnlCaps(ctx.permissions);
  if (need === "manage" ? !c.manage : !c.view)
    throw new WorkspaceError(403, need === "manage" ? "沒有各督導損益表的管理權限" : "沒有各督導損益表的檢視權限");
  return c;
}

// 在職、非 0000 門市
async function activeStores(ctx: any) {
  const rows = (await all(() => ctx.admin.from("stores").select("id,store_code,store_name,short_name").eq("is_active", true).order("store_code").order("id"))) as any[];
  return rows.filter((s) => s.store_code !== HQ_CODE);
}
// 督導名稱：store_managers（role_type='supervisor'，只算職稱含「督導」者，is_primary 優先、最早建立優先）＋ profiles.full_name
async function supervisorNames(ctx: any, storeIds: string[]) {
  const assigns: any[] = [];
  for (const part of chunks(storeIds, 100))
    assigns.push(...((await all(() => ctx.admin.from("store_managers").select("store_id,user_id,is_primary,created_at,user:profiles!store_managers_user_id_fkey(job_title)").eq("role_type", "supervisor").in("store_id", part).order("id"))) as any[]).map((a) => ({ ...a, job_title: a.user?.job_title ?? null })));
  const owner = pickSupervisors(assigns);
  const names = await profileNames(ctx, Array.from(new Set(owner.values())));
  const out = new Map<string, { id: string; name: string | null }>();
  for (const [storeId, uid] of Array.from(owner.entries())) out.set(storeId, { id: uid, name: names.get(uid) || null });
  return out;
}
async function profileNames(ctx: any, ids: string[]) {
  const names = new Map<string, string>();
  for (const part of chunks(Array.from(new Set(ids.filter(Boolean))), 100)) {
    const rows = (checked(await ctx.admin.from("profiles").select("id,full_name").in("id", part)) || []) as any[];
    for (const p of rows) if (p.full_name) names.set(p.id, p.full_name);
  }
  return names;
}
const ROW_COLS = "store_id,month,hq,sup,manual,fixed_override,pick_revenue,pick_gp,pick_rx,sup_changed_after_pick";
async function loadRows(ctx: any, year: number): Promise<StoreMonthRow[]> {
  return (await all(() => ctx.admin.from("supervisor_pnl_store_months").select(ROW_COLS).eq("year", year).order("store_id").order("month"))) as StoreMonthRow[];
}
async function loadYear(ctx: any, year: number) {
  const y = checked(await ctx.admin.from("supervisor_pnl_years").select("year,locked,locked_at,locked_by,row_version,hq_source,updated_at,updated_by").eq("year", year).maybeSingle()) as any;
  const t = checked(await ctx.admin.from("supervisor_pnl_template").select("values").eq("year", year).maybeSingle()) as any;
  return { y, template: normalizeTemplate(templateFromDb(t?.values)) };
}

async function getYear(ctx: any, url: URL) {
  const c = caps(ctx, "view");
  const year = parseYear(url.searchParams.get("year"));
  const [{ y, template }, rows, storeList, aliasRows, uploadRows, lockRows] = await Promise.all([
    loadYear(ctx, year),
    loadRows(ctx, year),
    activeStores(ctx),
    all(() => ctx.admin.from("supervisor_pnl_store_aliases").select("alias,store_id").order("alias")),
    all(() => ctx.admin.from("supervisor_pnl_uploads").select("id,year,kind,supervisor_label,file_name,uploaded_by,uploaded_at,summary").eq("year", year).order("uploaded_at", { ascending: false }).order("id")),
    all(() => ctx.admin.from("supervisor_pnl_locks").select("id,year,action,reason,actor,at").eq("year", year).order("at", { ascending: false }).order("id")),
  ]);
  const sups = await supervisorNames(ctx, storeList.map((s) => s.id));
  const names = await profileNames(ctx, [...uploadRows.map((u) => u.uploaded_by), ...lockRows.map((l) => l.actor), y?.locked_by]);
  // 只顯示「總部 JSON 或督導資料至少有一邊」的門市（規格第 18 點）；其餘門市放 storeOptions 給匯入對應用。
  const withData = new Set<string>();
  const opening = new Map<string, string>();
  for (const r of rows) {
    if (r.hq || r.sup) withData.add(r.store_id);
    const od = (r.hq as any)?.opening_date;
    if (od && !opening.has(r.store_id)) opening.set(r.store_id, od);
  }
  const shape = (s: any) => ({ id: s.id, code: s.store_code, shortName: s.short_name || s.store_name, name: s.store_name });
  return respond({
    year,
    locked: !!y?.locked,
    lockedAt: y?.locked_at ?? null,
    lockedBy: y?.locked_by ?? null,
    lockedByName: y?.locked_by ? names.get(y.locked_by) ?? null : null,
    version: y?.row_version ?? 1,
    hqSource: y?.hq_source ?? null,
    // 範本單位與計算函式一致：tax_rate 是百分比（5 = 5%）；資料庫存小數，這裡已換算。
    template,
    stores: storeList
      .filter((s) => withData.has(s.id))
      .map((s) => ({ ...shape(s), supervisorId: sups.get(s.id)?.id ?? null, supervisorName: sups.get(s.id)?.name ?? null, openingDate: opening.get(s.id) ?? null })),
    storeOptions: storeList.map(shape),
    rows,
    uploads: uploadRows.map((u) => ({ id: u.id, year: u.year, kind: u.kind, supervisorLabel: u.supervisor_label, fileName: u.file_name, uploadedBy: u.uploaded_by, uploadedByName: names.get(u.uploaded_by) ?? null, uploadedAt: u.uploaded_at, summary: u.summary })),
    locks: lockRows.map((l) => ({ id: l.id, year: l.year, action: l.action, reason: l.reason, actor: l.actor, actorName: names.get(l.actor) ?? null, at: l.at })),
    aliases: aliasRows.map((a) => ({ alias: a.alias, storeId: a.store_id })),
    caps: { manage: c.manage },
  });
}

async function getUpload(ctx: any, id: string) {
  caps(ctx, "view");
  if (!uuid(id)) throw new WorkspaceError(404, "找不到這筆上傳紀錄");
  const u = checked(await ctx.admin.from("supervisor_pnl_uploads").select("id,year,kind,supervisor_label,file_name,uploaded_by,uploaded_at,summary,parsed").eq("id", id).maybeSingle()) as any;
  if (!u) throw new WorkspaceError(404, "找不到這筆上傳紀錄");
  const names = await profileNames(ctx, [u.uploaded_by]);
  return respond({ id: u.id, year: u.year, kind: u.kind, supervisorLabel: u.supervisor_label, fileName: u.file_name, uploadedBy: u.uploaded_by, uploadedByName: names.get(u.uploaded_by) ?? null, uploadedAt: u.uploaded_at, summary: u.summary, parsed: u.parsed });
}
async function getLock(ctx: any, id: string) {
  caps(ctx, "view");
  if (!uuid(id)) throw new WorkspaceError(404, "找不到這筆鎖定紀錄");
  const l = checked(await ctx.admin.from("supervisor_pnl_locks").select("id,year,action,reason,actor,at,snapshot").eq("id", id).maybeSingle()) as any;
  if (!l) throw new WorkspaceError(404, "找不到這筆鎖定紀錄");
  const names = await profileNames(ctx, [l.actor]);
  return respond({ id: l.id, year: l.year, action: l.action, reason: l.reason, actor: l.actor, actorName: names.get(l.actor) ?? null, at: l.at, snapshot: l.snapshot });
}

async function rpc(ctx: any, fn: string, args: Record<string, unknown>) {
  const res = await ctx.admin.rpc(fn, { p_actor: ctx.user.id, ...args });
  if (res.error) {
    const e = rpcError(res.error.message);
    if (e.status >= 500) console.error("[workspace/supervisor-pnl] rpc failed:", fn, res.error.message);
    throw e;
  }
  return (res.data || {}) as any;
}

async function postHq(ctx: any, request: Request) {
  caps(ctx, "manage");
  const b = parseHqBody(await readJson(request));
  const r = await rpc(ctx, "workspace_supervisor_pnl_import_hq", { p_year: b.year, p_file: b.file, p_rows: b.rows });
  return respond({ success: true, version: r.version, uploadId: r.upload_id, rows: r.rows, stores: r.stores });
}
async function postSup(ctx: any, request: Request) {
  caps(ctx, "manage");
  const b = parseSupBody(await readJson(request));
  const r = await rpc(ctx, "workspace_supervisor_pnl_import_sup", { p_year: b.year, p_label: b.label, p_file: b.file, p_rows: b.rows });
  return respond({ success: true, version: r.version, uploadId: r.upload_id, rows: r.rows, stores: r.stores, flagged: r.flagged });
}
async function putSave(ctx: any, request: Request) {
  caps(ctx, "manage");
  const b = parseSaveBody(await readJson(request));
  const r = await rpc(ctx, "workspace_supervisor_pnl_save", { p_year: b.year, p_expected_version: b.version, p_ops: b.ops });
  return respond({ success: true, version: r.version, ops: r.ops });
}
async function putTemplate(ctx: any, request: Request) {
  caps(ctx, "manage");
  const b = parseTemplateBody(await readJson(request));
  const r = await rpc(ctx, "workspace_supervisor_pnl_template", { p_year: b.year, p_expected_version: b.version, p_values: b.values });
  return respond({ success: true, version: r.version, template: normalizeTemplate(templateFromDb(r.values)) });
}
async function postLock(ctx: any, request: Request) {
  caps(ctx, "manage");
  const b = parseLockBody(await readJson(request));
  const { y, template } = await loadYear(ctx, b.year);
  if (y?.locked) throw rpcError("WORKSPACE_LOCKED");
  if ((y?.row_version ?? 1) !== b.version) throw rpcError("WORKSPACE_CONFLICT");
  // 快照由伺服器用同一套計算函式重算，不信任前端；之後若有人寫入，資料庫會因版本不同回 409。
  const rows = await loadRows(ctx, b.year);
  const ids = Array.from(new Set(rows.map((r) => r.store_id)));
  const storeMap = new Map((await activeStores(ctx)).map((s) => [s.id, s]));
  const sups = await supervisorNames(ctx, ids);
  const snapshot = buildLockSnapshot({
    year: b.year,
    template,
    stores: ids.map((id) => {
      const s = storeMap.get(id);
      return { id, code: s?.store_code ?? null, shortName: s?.short_name || s?.store_name || id, supervisorName: sups.get(id)?.name ?? null };
    }),
    rows: rows.filter((r) => storeMap.has(r.store_id)),
  });
  const r = await rpc(ctx, "workspace_supervisor_pnl_lock", { p_year: b.year, p_expected_version: b.version, p_snapshot: snapshot });
  return respond({ success: true, version: r.version, lockId: r.lock_id, undecided: snapshot.undecided_count });
}
async function postUnlock(ctx: any, request: Request) {
  caps(ctx, "manage");
  const b = parseUnlockBody(await readJson(request));
  const r = await rpc(ctx, "workspace_supervisor_pnl_unlock", { p_year: b.year, p_reason: b.reason });
  return respond({ success: true, version: r.version, lockId: r.lock_id });
}
async function postAlias(ctx: any, request: Request) {
  caps(ctx, "manage");
  const b = parseAliasBody(await readJson(request));
  const r = await rpc(ctx, "workspace_supervisor_pnl_alias", { p_alias: b.alias, p_store_id: b.storeId });
  return respond({ success: true, alias: r.alias, storeId: r.store_id ?? null });
}

async function run(request: NextRequest, path: string[], method: string) {
  try {
    if (method !== "GET") checkOrigin(request);
    const ctx = await context({ profile: false });
    if (method === "GET") {
      if (path.length === 0) return await getYear(ctx, new URL(request.url));
      if (path.length === 2 && path[0] === "uploads") return await getUpload(ctx, path[1]);
      if (path.length === 2 && path[0] === "locks") return await getLock(ctx, path[1]);
    } else if (path.length === 1) {
      const key = `${method} ${path[0]}`;
      if (key === "POST hq") return await postHq(ctx, request);
      if (key === "POST sup") return await postSup(ctx, request);
      if (key === "PUT save") return await putSave(ctx, request);
      if (key === "PUT template") return await putTemplate(ctx, request);
      if (key === "POST lock") return await postLock(ctx, request);
      if (key === "POST unlock") return await postUnlock(ctx, request);
      if (key === "POST alias") return await postAlias(ctx, request);
    }
    throw new WorkspaceError(404, "找不到此操作");
  } catch (e) {
    if (e instanceof PnlHttpError) return failed(new WorkspaceError(e.status, e.message));
    return failed(e);
  }
}
type C = { params: { path?: string[] } };
export const GET = (r: NextRequest, c: C) => run(r, c.params.path || [], "GET");
export const POST = (r: NextRequest, c: C) => run(r, c.params.path || [], "POST");
export const PUT = (r: NextRequest, c: C) => run(r, c.params.path || [], "PUT");
