// 設備盤點 API（/api/workspace/general-affairs/stocktakes/**）。規則本體在 stocktake-rules.ts；寫入全部走資料庫函式 ga_ws_stocktake_*（同一交易寫事件、驗權限）。
// 讀取：盤點資料表只開給 service_role，所以這裡先自己判斷看得到哪些（總務／核准／查看看全部；只有初盤權限的店長只看自己門市的單位），再用 admin client 讀。
// 權限語意與正式區 has_permission 相同（ctx.permissions，不檢查 roles.is_active、沒有 admin 放行）。
import { NextRequest } from "next/server";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { isUuid, orIlike } from "./rules";
import {
  STOCKTAKE_MESSAGES, classifyItem, effectiveDisposition, extractQrToken, stocktakeAbilities, validateCreatePayload, validateMarkPayload,
  STOCKTAKE_ACTIONS, type DiffTag, type StocktakeAction, type StocktakeItemKind,
} from "./stocktake-rules";
import { SCAN_MESSAGES } from "./scan";
import * as XLSX from "xlsx";
import { ALL_SHEET, DETAIL_COL_WIDTHS, DETAIL_HEADERS, DIFF_SHEET, EXPORT_FILE_PREFIX, SUMMARY_SHEET, applyPartCodes, buildReportSheets, canExportReport, readAllPages } from "./stocktake-export";
import { GaError, body, must, respond, rpc, type Context } from "./server";

const PLAN_SELECT =
  "id,plan_no,name,base_date,stocktake_type,sample_percent,status,note,snapshot_equipment_count,snapshot_quantity_count,created_by_name,created_at,updated_at,recount_started_at,submitted_by_name,submitted_at,approved_by_name,approved_at,approved_note,last_reject_by_name,last_reject_at,last_reject_reason,closed_at,canceled_by_name,canceled_at,canceled_reason";
const UNIT_SELECT = "id,plan_id,unit_kind,store_id,department_id,location_id,label,count_done_at,count_done_by_name";
const ITEM_SELECT =
  "id,plan_id,unit_id,item_kind,equipment_id,item_name,asset_code,property_no,brand_model,serial_number,snap_status,snap_location,snap_custodian,part_id,inventory_location_id,part_code,base_unit,system_qty,count_result,counted_qty,condition,custodian_mismatch,location_mismatch,label_missing,actual_location_text,actual_custodian_text,count_note,counted_at,counted_by_name,recount_result,recount_qty,recount_note,recounted_at,recounted_by_name,disposition,review_note,applied_at,apply_result";
const EQ_SELECT = "id,name,asset_code,store_id,status,deleted_at,qr_token_revoked_at,area,location_detail";
const PLAN_BASIC_SELECT = "id,plan_no,name,base_date,stocktake_type,status,created_at,updated_at";
const TODO_SELECT = "id,plan_id,item_id,item_name,place_text,scan_info,status,equipment_id,done_at,done_by_name,canceled_at,canceled_by_name,canceled_reason,created_at";
const ITEM_CAP = 10000;
const PAGE = 1000;

type Row = Record<string, any>;
type Access = { manage: boolean; approve: boolean; view: boolean; count: boolean; wide: boolean; myStores: string[] };

export async function stocktakesApi(ctx: Context, request: NextRequest, rest: string[]) {
  const [a, b, c] = rest;
  const m = request.method;
  if (!a && m === "GET") return list(ctx);
  if (!a && m === "POST") return create(ctx, request);
  if (a === "scope-options" && !b && m === "GET") return scopeOptions(ctx, new URL(request.url));
  if (a === "mine" && !b && m === "GET") return mine(ctx);
  if (a === "card-todos" && !b && m === "GET") return cardTodos(ctx, new URL(request.url));
  if (a === "card-todos" && b && c === "cancel" && m === "POST") return cancelCardTodo(ctx, request, b);
  if (a === "card-todos" && b && c === "complete" && m === "POST") return completeCardTodo(ctx, request, b);
  if (a === "items" && b && c === "mark" && m === "POST") return markItem(ctx, request, b);
  if (a === "items" && b && c === "review" && m === "PATCH") return reviewItem(ctx, request, b);
  if (a === "units" && b && c === "done" && m === "POST") return unitDone(ctx, request, b);
  if (a && !b && m === "GET") return one(ctx, a);
  if (a && b === "report" && !c && m === "GET") return report(ctx, a, new URL(request.url));
  if (a && b === "report" && c === "export" && m === "GET") return exportReport(ctx, a);
  if (a && b === "items" && !c && m === "GET") return unitItems(ctx, a, new URL(request.url));
  if (a && b === "lookup" && !c && m === "GET") return lookup(ctx, a, new URL(request.url));
  if (a && b === "surplus" && !c && m === "POST") return addSurplus(ctx, request, a);
  if (a && b === "actions" && !c && m === "POST") return act(ctx, request, a);
  throw new GaError(404, "找不到這個功能");
}

// --------------------------------------------------------------------------- 權限與範圍
async function myStoreIds(ctx: Context): Promise<string[]> {
  const rows = ((await must((adminClient() as any).from("store_managers").select("store_id").eq("user_id", ctx.user.id))) as Row[]) || [];
  return Array.from(new Set(rows.map((r) => r.store_id as string)));
}

async function access(ctx: Context): Promise<Access> {
  const manage = dbCan(ctx.permissions, GA.stocktakeManage);
  const approve = dbCan(ctx.permissions, GA.stocktakeApprove);
  const view = dbCan(ctx.permissions, GA.stocktakeView);
  const count = dbCan(ctx.permissions, GA.stocktakeCount);
  const wide = manage || approve || view;
  const myStores = count && !manage ? await myStoreIds(ctx) : [];
  if (!wide && !(count && myStores.length)) throw new GaError(403, count ? "您還沒有被登錄為任何門市的名單成員，不能初盤" : STOCKTAKE_MESSAGES.noView);
  return { manage, approve, view, count, wide, myStores };
}

/** 登入者能初盤哪些單位：總務全部；店長只限自己是名單成員的門市。 */
const countableUnit = (acc: Access, unit: Row) => acc.manage || (acc.count && !!unit.store_id && acc.myStores.includes(unit.store_id));

async function loadPlan(rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "盤點計畫 id 格式錯誤");
  const plan = (await must((adminClient() as any).from("ga_stocktake_plans").select(PLAN_SELECT).eq("id", rawId).maybeSingle())) as Row | null;
  if (!plan) throw new GaError(404, STOCKTAKE_MESSAGES.notFound);
  return plan;
}

async function loadUnits(planIds: string[]) {
  if (!planIds.length) return [] as Row[];
  return ((await must((adminClient() as any).from("ga_stocktake_units").select(UNIT_SELECT).in("plan_id", planIds).order("created_at").order("id"))) as Row[]) || [];
}

async function progressFor(planIds: string[]) {
  const out = new Map<string, { total: number; counted: number; surplus: number }>();
  if (!planIds.length) return { byUnit: out, byPlan: new Map<string, { total: number; counted: number; surplus: number }>() };
  const { data, error } = await (adminClient() as any).rpc("ga_stocktake_progress", { p_plan_ids: planIds });
  if (error) throw new GaError(503, "盤點進度讀取失敗，請稍後重試");
  const byPlan = new Map<string, { total: number; counted: number; surplus: number }>();
  for (const r of (data || []) as Row[]) {
    out.set(r.unit_id, { total: r.total, counted: r.counted, surplus: r.surplus });
    const p = byPlan.get(r.plan_id) || { total: 0, counted: 0, surplus: 0 };
    p.total += r.total; p.counted += r.counted; p.surplus += r.surplus;
    byPlan.set(r.plan_id, p);
  }
  return { byUnit: out, byPlan };
}

/** 設備項目快照沒有品號時，批次（每 100 筆一次 in 查詢）由設備的品號主檔補上；不改資料庫。 */
async function fillPartCodes(rows: Row[]): Promise<Row[]> {
  const need = Array.from(new Set(rows.filter((r) => !r.part_code && r.equipment_id).map((r) => r.equipment_id as string)));
  if (!need.length) return rows;
  const admin = adminClient() as any;
  const equipmentPart = new Map<string, string | null>();
  for (let i = 0; i < need.length; i += 100) {
    const eqs = ((await must(admin.from("ga_equipment").select("id,part_id").in("id", need.slice(i, i + 100)))) as Row[]) || [];
    for (const e of eqs) equipmentPart.set(e.id as string, (e.part_id as string) || null);
  }
  const partIds = Array.from(new Set(Array.from(equipmentPart.values()).filter(Boolean) as string[]));
  const partCode = new Map<string, string | null>();
  for (let i = 0; i < partIds.length; i += 100) {
    const ps = ((await must(admin.from("ga_parts").select("id,part_code").in("id", partIds.slice(i, i + 100)))) as Row[]) || [];
    for (const p of ps) partCode.set(p.id as string, (p.part_code as string) || null);
  }
  return applyPartCodes(rows, equipmentPart, partCode);
}

/** 一次讀完某份計畫的項目（PostgREST 單次最多 1000 筆，分頁讀；上限 10000 筆）。 */
async function loadItems(planId: string, filter?: (q: any) => any): Promise<Row[]> {
  const all: Row[] = [];
  for (let from = 0; from < ITEM_CAP; from += PAGE) {
    let q = (adminClient() as any).from("ga_stocktake_items").select(ITEM_SELECT).eq("plan_id", planId);
    if (filter) q = filter(q);
    const rows = ((await must(q.order("created_at").order("id").range(from, from + PAGE - 1))) as Row[]) || [];
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  return fillPartCodes(all);
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
function normalizeItem(r: Row): Row & { tags: DiffTag[] } {
  const x = { ...r, system_qty: num(r.system_qty), counted_qty: num(r.counted_qty), recount_qty: num(r.recount_qty) } as unknown as Row & { item_kind: StocktakeItemKind };
  const tags = classifyItem(x);
  return { ...x, tags, effective_disposition: effectiveDisposition(x) };
}

// --------------------------------------------------------------------------- 讀取
async function list(ctx: Context) {
  const acc = await access(ctx);
  const admin = adminClient() as any;
  let plans: Row[];
  if (acc.wide) {
    plans = ((await must(admin.from("ga_stocktake_plans").select(PLAN_SELECT).order("created_at", { ascending: false }).limit(200))) as Row[]) || [];
  } else {
    const units = ((await must(admin.from("ga_stocktake_units").select("plan_id").in("store_id", acc.myStores))) as Row[]) || [];
    const ids = Array.from(new Set(units.map((u) => u.plan_id as string)));
    plans = ids.length ? ((await must(admin.from("ga_stocktake_plans").select(PLAN_BASIC_SELECT).in("id", ids).order("created_at", { ascending: false }).limit(200))) as Row[]) || [] : [];
  }
  const { byUnit, byPlan } = await progressFor(plans.map((p) => p.id));
  // 非總務／查看者：進度只算自己門市的單位，不會看到別店進度。
  let mineByPlan = byPlan;
  if (!acc.wide) {
    const myUnits = await loadUnits(plans.map((p) => p.id));
    mineByPlan = new Map();
    for (const u of myUnits) {
      if (!u.store_id || !acc.myStores.includes(u.store_id)) continue;
      const pr = byUnit.get(u.id);
      if (!pr) continue;
      const cur = mineByPlan.get(u.plan_id) || { total: 0, counted: 0, surplus: 0 };
      cur.total += pr.total; cur.counted += pr.counted; cur.surplus += pr.surplus;
      mineByPlan.set(u.plan_id, cur);
    }
  }
  return respond({
    data: plans.map((p) => ({ ...p, progress: mineByPlan.get(p.id) || { total: 0, counted: 0, surplus: 0 }, ...stocktakeAbilities(p.status, { manage: acc.manage, approve: acc.approve, countUnits: acc.myStores.length > 0 }) })),
    permissions: { create: acc.manage, approve: acc.approve, manage: acc.manage, count: acc.count },
  });
}

async function scopeOptions(ctx: Context, url: URL) {
  if (!dbCan(ctx.permissions, GA.stocktakeManage)) throw new GaError(403, STOCKTAKE_MESSAGES.noManage);
  const kind = url.searchParams.get("kind") || "STORE";
  const q = (url.searchParams.get("q") || "").trim();
  const admin = adminClient() as any;
  if (kind === "STORE") {
    let s = admin.from("stores").select("id,store_code,store_name,short_name").eq("is_active", true).order("store_code").limit(60);
    if (q) s = s.or(orIlike(["store_code", "store_name", "short_name"], q));
    const rows = ((await must(s)) as Row[]) || [];
    return respond({ data: rows.map((r) => ({ id: r.id, label: `${r.store_code} ${r.short_name || r.store_name}` })) });
  }
  if (kind === "DEPARTMENT") {
    let s = admin.from("organization_units").select("id,code,name,type,status").eq("status", "active").order("sort_order").order("name").limit(60);
    if (q) s = s.or(orIlike(["code", "name"], q));
    const rows = ((await must(s)) as Row[]) || [];
    return respond({ data: rows.map((r) => ({ id: r.id, label: r.name })) });
  }
  if (kind === "LOCATION") {
    let s = admin.from("ga_inventory_locations").select("id,code,name,is_active").is("deleted_at", null).eq("is_active", true).order("code").limit(60);
    if (q) s = s.or(orIlike(["code", "name"], q));
    const rows = ((await must(s)) as Row[]) || [];
    return respond({ data: rows.map((r) => ({ id: r.id, label: `${r.code ? r.code + " " : ""}${r.name}` })) });
  }
  throw new GaError(400, "範圍類型錯誤");
}

/** 初盤入口：登入者可以初盤的單位（只含初盤中的計畫）。 */
async function mine(ctx: Context) {
  const acc = await access(ctx);
  if (!acc.manage && !acc.myStores.length) return respond({ data: [] });
  const admin = adminClient() as any;
  const plans = ((await must(admin.from("ga_stocktake_plans").select("id,plan_no,name,base_date,stocktake_type,status").eq("status", "COUNTING").order("created_at", { ascending: false }).limit(50))) as Row[]) || [];
  const units = (await loadUnits(plans.map((p) => p.id))).filter((u) => countableUnit(acc, u));
  const { byUnit } = await progressFor(plans.map((p) => p.id));
  return respond({
    data: units.map((u) => ({ ...u, plan: plans.find((p) => p.id === u.plan_id), progress: byUnit.get(u.id) || { total: 0, counted: 0, surplus: 0 } })),
  });
}

async function one(ctx: Context, rawId: string) {
  const acc = await access(ctx);
  const plan = await loadPlan(rawId);
  const allUnits = await loadUnits([plan.id]);
  const units = acc.wide ? allUnits : allUnits.filter((u) => countableUnit(acc, u));
  if (!units.length) throw new GaError(404, STOCKTAKE_MESSAGES.notFound);
  const { byUnit } = await progressFor([plan.id]);
  const admin = adminClient() as any;
  const events = acc.wide ? ((await must(admin.from("ga_stocktake_events").select("id,event_type,from_status,to_status,actor_name,note,payload,created_at").eq("plan_id", plan.id).neq("event_type", "ITEM_APPLIED").order("created_at").limit(300))) as Row[]) || [] : [];
  const summary = acc.wide ? ((await must(admin.rpc("ga_stocktake_summary", { p_plan_id: plan.id }))) as Row) : null;
  // 核准後的後續：補建卡待辦與盤虧產生的報廢單草稿（總務、核准人、查看者與財產管理者看得到）
  const followUps = acc.wide || dbCan(ctx.permissions, GA.propertyManage) ? await followUpsOf(plan.id) : { card_todos: [], scrap_orders: [] };
  return respond({
    data: {
      ...plan,
      ...followUps,
      card_todo_abilities: cardTodoAbilities(ctx),
      units: units.map((u) => ({ ...u, progress: byUnit.get(u.id) || { total: 0, counted: 0, surplus: 0 }, can_count: plan.status === "COUNTING" && countableUnit(acc, u) })),
      summary,
      events,
      ...stocktakeAbilities(plan.status, { manage: acc.manage, approve: acc.approve, countUnits: units.some((u) => countableUnit(acc, u)) }),
      permissions: { manage: acc.manage, approve: acc.approve, view: acc.wide },
    },
  });
}

// --------------------------------------------------------------------------- 補建卡待辦與報廢草稿
const cardTodoAbilities = (ctx: Context) => ({
  build: dbCan(ctx.permissions, GA.propertyManage),
  cancel: dbCan(ctx.permissions, GA.stocktakeManage) || dbCan(ctx.permissions, GA.propertyManage),
});

async function followUpsOf(planId: string) {
  const admin = adminClient() as any;
  // 分頁讀完（不再只取前 500 筆）；讀到上限仍滿頁會標記 truncated，匯出時在摘要頁註明
  const [todos, scraps] = await Promise.all([
    readAllPages<Row>(async (from, to) => ((await must(admin.from("ga_stocktake_card_todos").select(TODO_SELECT).eq("plan_id", planId).order("created_at").order("id").range(from, to))) as Row[]) || [], PAGE, ITEM_CAP),
    readAllPages<Row>(async (from, to) => ((await must(admin.from("ga_equipment_scrap_orders").select("id,scrap_no,equipment_id,equipment_name,equipment_code,status,created_at").eq("source_type", "STOCKTAKE").eq("source_id", planId).order("created_at").order("id").range(from, to))) as Row[]) || [], PAGE, ITEM_CAP),
  ]);
  return { card_todos: todos.rows, scrap_orders: scraps.rows, truncated: todos.truncated || scraps.truncated };
}

/** 補建卡待辦清單（總務端）：可依狀態與計畫篩選；預設只看待處理。看得到的人：盤點查看／管理／核准或財產管理。 */
async function cardTodos(ctx: Context, url: URL) {
  if (!(dbCan(ctx.permissions, GA.stocktakeView) || dbCan(ctx.permissions, GA.stocktakeManage) || dbCan(ctx.permissions, GA.stocktakeApprove) || dbCan(ctx.permissions, GA.propertyManage))) {
    throw new GaError(403, STOCKTAKE_MESSAGES.noView);
  }
  const status = (url.searchParams.get("status") || "OPEN").trim();
  if (status !== "ALL" && !["OPEN", "DONE", "CANCELLED"].includes(status)) throw new GaError(400, "狀態參數錯誤");
  const planId = (url.searchParams.get("planId") || "").trim();
  if (planId && !isUuid(planId)) throw new GaError(400, "盤點計畫 id 格式錯誤");
  const admin = adminClient() as any;
  let q = admin.from("ga_stocktake_card_todos").select(TODO_SELECT).order("created_at", { ascending: false }).limit(200);
  if (status !== "ALL") q = q.eq("status", status);
  if (planId) q = q.eq("plan_id", planId);
  const rows = ((await must(q)) as Row[]) || [];
  const planIds = Array.from(new Set(rows.map((r) => r.plan_id as string)));
  const plans = planIds.length ? (((await must(admin.from("ga_stocktake_plans").select("id,plan_no,name").in("id", planIds))) as Row[]) || []) : [];
  const byId = new Map(plans.map((p) => [p.id as string, p]));
  return respond({ data: rows.map((r) => ({ ...r, plan_no: byId.get(r.plan_id)?.plan_no || null, plan_name: byId.get(r.plan_id)?.name || null })), permissions: cardTodoAbilities(ctx) });
}

async function cancelCardTodo(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "待辦 id 格式錯誤");
  const b = await body(request);
  const r = await rpc(ctx, "ga_ws_stocktake_card_todo_cancel", { p_todo_id: rawId, p_reason: typeof b.reason === "string" ? b.reason : "" });
  return respond({ data: r.data });
}

async function completeCardTodo(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "待辦 id 格式錯誤");
  const b = await body(request);
  if (!isUuid(b.equipment_id)) throw new GaError(400, "請指定建好的設備");
  const r = await rpc(ctx, "ga_ws_stocktake_card_todo_complete", { p_todo_id: rawId, p_equipment_id: b.equipment_id });
  return respond({ data: r.data });
}

/** 單位清冊（初盤畫面用）：只回登入者能初盤或能查看的單位。 */
async function unitItems(ctx: Context, rawId: string, url: URL) {
  const acc = await access(ctx);
  const plan = await loadPlan(rawId);
  const unitId = (url.searchParams.get("unitId") || "").trim();
  if (!isUuid(unitId)) throw new GaError(400, "請指定盤點單位");
  const unit = ((await loadUnits([plan.id])) as Row[]).find((u) => u.id === unitId);
  if (!unit || (!acc.wide && !countableUnit(acc, unit))) throw new GaError(404, STOCKTAKE_MESSAGES.notFound);
  const items = await loadItems(plan.id, (q) => q.eq("unit_id", unitId));
  return respond({ data: items.map(normalizeItem), unit: { ...unit, can_count: plan.status === "COUNTING" && countableUnit(acc, unit) && (!unit.count_done_at || acc.manage) }, plan: { id: plan.id, plan_no: plan.plan_no, name: plan.name, status: plan.status } });
}

/** 差異報告：全部項目逐筆帶差異標籤；可用 tag／unitId／q 篩選。給總務、核准人、查看者。 */
async function report(ctx: Context, rawId: string, url: URL) {
  const acc = await access(ctx);
  if (!acc.wide) throw new GaError(403, STOCKTAKE_MESSAGES.noView);
  const plan = await loadPlan(rawId);
  const tag = (url.searchParams.get("tag") || "").trim();
  const unitId = (url.searchParams.get("unitId") || "").trim();
  const q = (url.searchParams.get("q") || "").trim().toLowerCase();
  const diffOnly = url.searchParams.get("diffOnly") !== "0";
  if (tag && !["SURPLUS", "MISSING", "MISMATCH", "IDLE", "DAMAGED", "UNCOUNTED"].includes(tag)) throw new GaError(400, "差異類型參數錯誤");
  if (unitId && !isUuid(unitId)) throw new GaError(400, "單位參數錯誤");
  const units = await loadUnits([plan.id]);
  const unitName = new Map(units.map((u) => [u.id, u.label]));
  let items = (await loadItems(plan.id, unitId ? (qq) => qq.eq("unit_id", unitId) : undefined)).map(normalizeItem);
  const summary = (await must((adminClient() as any).rpc("ga_stocktake_summary", { p_plan_id: plan.id }))) as Row;
  if (tag) items = items.filter((i) => (i.tags as DiffTag[]).includes(tag as DiffTag));
  else if (diffOnly) items = items.filter((i) => i.tags.length > 0);
  if (q) items = items.filter((i) => [i.item_name, i.asset_code, i.property_no, i.serial_number, i.part_code, i.snap_location].some((v) => String(v || "").toLowerCase().includes(q)));
  return respond({
    data: items.map((i) => ({ ...i, unit_label: unitName.get(i.unit_id) || null })),
    summary,
    plan: { ...plan, ...stocktakeAbilities(plan.status, { manage: acc.manage, approve: acc.approve }) },
    truncated: items.length >= ITEM_CAP,
  });
}

/** 差異報告匯出 .xlsx：不受畫面篩選與分頁影響，輸出摘要／差異明細／全部盤點明細三個分頁。權限與差異報告相同。 */
async function exportReport(ctx: Context, rawId: string) {
  const acc = await access(ctx);
  if (!canExportReport(acc)) throw new GaError(403, STOCKTAKE_MESSAGES.noView);
  const plan = await loadPlan(rawId);
  const [units, items, followUps] = await Promise.all([loadUnits([plan.id]), loadItems(plan.id), followUpsOf(plan.id)]);
  const sheets = buildReportSheets({ plan, units, items, scraps: followUps.scrap_orders, todos: followUps.card_todos, truncated: items.length >= ITEM_CAP || followUps.truncated });
  const wb = XLSX.utils.book_new();
  const sum = XLSX.utils.aoa_to_sheet([["項目", "內容"], ...sheets.summary]);
  sum["!cols"] = [{ wch: 34 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, sum, SUMMARY_SHEET);
  for (const [name, rows] of [[DIFF_SHEET, sheets.diff], [ALL_SHEET, sheets.all]] as const) {
    const ws = XLSX.utils.json_to_sheet(rows, { header: [...DETAIL_HEADERS] });
    ws["!cols"] = DETAIL_COL_WIDTHS.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  const buffer: Buffer = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  const fileName = `${EXPORT_FILE_PREFIX}${plan.plan_no}.xlsx`;
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename=stocktake-report.xlsx; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      "Cache-Control": "no-store",
      "X-Export-Rows": String(items.length),
      ...(items.length >= ITEM_CAP || followUps.truncated ? { "X-Export-Truncated": "true" } : {}),
    },
  });
}

/** 掃到 QR（永久網址或 token）或輸入設備卡號：回這份清冊內對應的項目；清冊外回設備資料讓使用者決定記為盤盈。 */
async function lookup(ctx: Context, rawId: string, url: URL) {
  const acc = await access(ctx);
  const plan = await loadPlan(rawId);
  const units0 = await loadUnits([plan.id]);
  if (!acc.wide && !units0.some((u) => countableUnit(acc, u))) throw new GaError(403, STOCKTAKE_MESSAGES.noView);
  const code = (url.searchParams.get("code") || "").trim();
  if (!code || code.length > 300) throw new GaError(400, "請掃描 QR Code 或輸入設備卡號");
  const admin = adminClient() as any;
  const token = extractQrToken(code);
  let eq: Row | null;
  if (token) eq = (await must(admin.from("ga_equipment").select(EQ_SELECT).eq("qr_token", token).maybeSingle())) as Row | null;
  else eq = ((await must(admin.from("ga_equipment").select(EQ_SELECT).in("asset_code", [code, code.toUpperCase()]).limit(1))) as Row[])[0] || null;
  if (!eq || eq.deleted_at) throw new GaError(404, "找不到這個 QR Code 或設備卡號對應的設備");
  const units = await loadUnits([plan.id]);
  const rawItem = ((await must(admin.from("ga_stocktake_items").select(ITEM_SELECT).eq("plan_id", plan.id).eq("equipment_id", eq.id).maybeSingle())) as Row | null) || null;
  const item = rawItem ? (await fillPartCodes([rawItem]))[0] : null;
  if (item) {
    const unit = units.find((u) => u.id === item.unit_id)!;
    if (!acc.wide && !countableUnit(acc, unit)) throw new GaError(403, "這件設備在別的單位的清冊內，不是您的門市");
    return respond({ data: { item: normalizeItem(item), unit: { ...unit, can_count: plan.status === "COUNTING" && countableUnit(acc, unit) }, equipment: eq } });
  }
  // 清冊外：作廢標籤、已報廢或退役的設備不能記為盤盈。
  if (eq.qr_token_revoked_at || eq.status === "SCRAPPED" || eq.status === "RETIRED") throw new GaError(404, SCAN_MESSAGES.revoked);
  // 非總務／查看者只拿到名稱與卡號，不回門市、位置、狀態。
  const equipment = acc.wide ? eq : { id: eq.id, name: eq.name, asset_code: eq.asset_code };
  return respond({ data: { item: null, unit: null, equipment } });
}

// --------------------------------------------------------------------------- 寫入
async function create(ctx: Context, request: NextRequest) {
  if (!dbCan(ctx.permissions, GA.stocktakeManage)) throw new GaError(403, STOCKTAKE_MESSAGES.noManage);
  const v = validateCreatePayload(await body(request));
  if (!v.ok) throw new GaError(400, v.message);
  const r = await rpc(ctx, "ga_ws_stocktake_create", { p_payload: v.value });
  return respond({ data: r.data }, 201);
}

async function itemKind(rawId: string): Promise<StocktakeItemKind> {
  if (!isUuid(rawId)) throw new GaError(400, "項目 id 格式錯誤");
  const r = (await must((adminClient() as any).from("ga_stocktake_items").select("item_kind").eq("id", rawId).maybeSingle())) as Row | null;
  if (!r) throw new GaError(404, "找不到這筆盤點項目");
  return r.item_kind as StocktakeItemKind;
}

async function markItem(ctx: Context, request: NextRequest, rawId: string) {
  const v = validateMarkPayload(await body(request), await itemKind(rawId));
  if (!v.ok) throw new GaError(400, v.message);
  const r = await rpc(ctx, "ga_ws_stocktake_mark", { p_item_id: rawId, p_payload: v.value });
  return respond({ data: normalizeItem(r.data) });
}

async function reviewItem(ctx: Context, request: NextRequest, rawId: string) {
  await itemKind(rawId);
  const b = await body(request);
  const allowed = ["recount_result", "recount_qty", "condition", "custodian_mismatch", "location_mismatch", "label_missing", "actual_location_text", "actual_custodian_text", "recount_note", "review_note", "disposition"];
  const payload: Record<string, unknown> = {};
  for (const k of allowed) if (k in b) payload[k] = b[k] === null ? "" : b[k];
  if (!Object.keys(payload).length) throw new GaError(400, "沒有要更新的內容");
  const r = await rpc(ctx, "ga_ws_stocktake_review", { p_item_id: rawId, p_payload: payload });
  return respond({ data: normalizeItem(r.data) });
}

async function addSurplus(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "盤點計畫 id 格式錯誤");
  const b = await body(request);
  if (!isUuid(b.unit_id)) throw new GaError(400, "請指定盤點單位");
  if (b.equipment_id !== undefined && b.equipment_id !== null && !isUuid(b.equipment_id)) throw new GaError(400, "設備 id 格式錯誤");
  const r = await rpc(ctx, "ga_ws_stocktake_add_surplus", {
    p_plan_id: rawId,
    p_unit_id: b.unit_id,
    p_payload: { equipment_id: b.equipment_id || null, name: typeof b.name === "string" ? b.name : null, note: typeof b.note === "string" ? b.note : null },
  });
  return respond({ data: normalizeItem(r.data) }, 201);
}

async function unitDone(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "單位 id 格式錯誤");
  const b = await body(request);
  const r = await rpc(ctx, "ga_ws_stocktake_unit_done", { p_unit_id: rawId, p_done: b.done !== false, p_force: b.force === true });
  return respond({ data: r.data });
}

async function act(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "盤點計畫 id 格式錯誤");
  const b = await body(request);
  if (!(STOCKTAKE_ACTIONS as readonly string[]).includes(b.action)) throw new GaError(400, "操作錯誤");
  const action = b.action as StocktakeAction;
  const note = typeof b.note === "string" ? b.note : null;
  const r = await rpc(ctx, "ga_ws_stocktake_transition", { p_plan_id: rawId, p_action: action, p_note: note, p_force: b.force === true });
  return respond({ data: r.data });
}

