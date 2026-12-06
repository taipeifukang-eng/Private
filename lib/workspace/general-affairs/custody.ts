// 人員設備交接單、總務暫管清單、人資保管設備提醒 API。
//   /api/workspace/general-affairs/custody-handovers/**  人員設備交接單（總務建單、簽名、結案）
//   /api/workspace/general-affairs/custody-holding/**    總務暫管清單（整份轉給新人）
//   /api/workspace/general-affairs/custody-reminder      人員異動／離職畫面的保管設備提醒（人資，只讀）
// 讀取走 service_role 再依權限過濾；寫入全部走資料庫函式 ga_ws_custody_*（同一交易寫歷程與設備保管人事件）。
import { NextRequest } from "next/server";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { CUSTODY_OUTCOME_LABEL, CUSTODY_REASON_LABEL, CUSTODY_REASONS, CUSTODY_STATUS_LABEL, CUSTODY_STATUSES, custodyAbilities, HOLDING_STATUS_LABEL, HOLDING_STATUSES, holdingAbilities, validateCustodySign } from "./handover-rules";
import { isUuid, orIlike, pagingMeta, parsePaging } from "./rules";
import { GaError, body, must, respond, rpc, type Context } from "./server";

type Row = Record<string, any>;
const manage = (ctx: Context) => dbCan(ctx.permissions, GA.handoverManage);
const requireManage = (ctx: Context) => {
  if (!manage(ctx)) throw new GaError(403, "沒有人員設備交接的操作權限");
};
/** 讀取（清單、明細、選人員）：交接唯讀或交接管理都可以；寫入仍只認 manage。 */
const requireRead = (ctx: Context) => {
  if (!dbCan(ctx.permissions, GA.handoverView, GA.handoverManage)) throw new GaError(403, "沒有查看人員設備交接的權限");
};
const requireAccess = (ctx: Context, request: NextRequest) => (request.method === "GET" ? requireRead(ctx) : requireManage(ctx));
const HANDOVER_COLUMNS =
  "id,handover_no,employee_id,employee_code,employee_name,department_name,position,reason_kind,receiver_employee_id,receiver_name,status,sign_method,signed_at,signed_by_name,outcome,moved_count,skipped_count,note,closed_by_name,closed_at,canceled_by_name,canceled_at,canceled_reason,created_by_name,created_at,updated_at";
const HOLDING_COLUMNS =
  "id,holding_no,source_handover_id,origin_employee_id,origin_employee_code,origin_employee_name,origin_department_name,origin_position,status,transferred_to_employee_id,transferred_to_name,transferred_at,transferred_by_name,transfer_note,created_by_name,created_at,updated_at";
const HELD = (q: any) => q.not("custodian_employee_id", "is", null).is("deleted_at", null).neq("status", "SCRAPPED");

export async function custodyHandoversApi(ctx: Context, request: NextRequest, rest: string[]) {
  requireAccess(ctx, request);
  const [id, action] = rest;
  const m = request.method;
  if (!id && m === "GET") return list(ctx, new URL(request.url));
  if (!id && m === "POST") return create(ctx, request);
  if (id === "employees" && !action && m === "GET") return employees(new URL(request.url));
  if (id === "receivers" && !action && m === "GET") return receivers(new URL(request.url));
  if (id && !action && m === "GET") return one(ctx, id);
  if (id && !action && m === "PATCH") return update(ctx, request, id);
  if (id && action === "sign" && m === "POST") return signOrder(ctx, request, id);
  if (id && action === "close" && m === "POST") return close(ctx, id);
  if (id && action === "cancel" && m === "POST") return cancel(ctx, request, id);
  throw new GaError(404, "找不到這個功能");
}

export async function custodyHoldingApi(ctx: Context, request: NextRequest, rest: string[]) {
  requireAccess(ctx, request);
  const [id, action] = rest;
  const m = request.method;
  if (!id && m === "GET") return holdingList(ctx, new URL(request.url));
  if (id && !action && m === "GET") return holdingOne(ctx, id);
  if (id && action === "transfer" && m === "POST") return holdingTransfer(ctx, request, id);
  throw new GaError(404, "找不到這個功能");
}

function decorate(ctx: Context, o: Row) {
  return {
    ...o,
    status_label: (CUSTODY_STATUS_LABEL as Record<string, string>)[o.status] || o.status,
    reason_label: (CUSTODY_REASON_LABEL as Record<string, string>)[o.reason_kind] || o.reason_kind,
    outcome_label: o.outcome ? CUSTODY_OUTCOME_LABEL[o.outcome] || o.outcome : null,
    ...custodyAbilities(o as any, { manage: manage(ctx) }),
  };
}

async function list(ctx: Context, url: URL) {
  const p = url.searchParams;
  const { page, pageSize, from, to } = parsePaging(p, { pageSize: 20, max: 100 });
  const status = (p.get("status") || "").trim();
  if (status && !(CUSTODY_STATUSES as readonly string[]).includes(status)) throw new GaError(400, "狀態參數錯誤");
  const q = (p.get("q") || "").trim();
  let query = (adminClient() as any).from("ga_custody_handovers").select(HANDOVER_COLUMNS, { count: "exact" });
  if (status) query = query.eq("status", status);
  if (q) query = query.or(orIlike(["handover_no", "employee_name", "employee_code"], q));
  const res = await query.order("created_at", { ascending: false }).order("id").range(from, to);
  if (res.error) throw new GaError(503, "資料讀取失敗，請稍後重試");
  const ids = (res.data || []).map((r: Row) => r.id);
  const counts = new Map<string, number>();
  if (ids.length) {
    const items = ((await must((adminClient() as any).from("ga_custody_handover_items").select("order_id").in("order_id", ids))) as Row[]) || [];
    for (const i of items) counts.set(i.order_id, (counts.get(i.order_id) || 0) + 1);
  }
  const total = res.count || 0;
  return respond({ data: (res.data || []).map((r: Row) => ({ ...decorate(ctx, r), item_count: counts.get(r.id) || 0 })), total, meta: pagingMeta(page, pageSize, total) });
}

/** 建單時挑人：有保管中設備的人排前面，顯示件數；可用姓名或員編搜尋（離職者也列出）。 */
async function employees(url: URL) {
  const q = (url.searchParams.get("q") || "").trim();
  // 分組與搜尋都在資料庫端做（ga_custody_held_employees），不受 PostgREST 預設 1000 列上限影響。
  const res = await (adminClient() as any).rpc("ga_custody_held_employees", { p_q: q || null, p_limit: 50 });
  if (res.error) throw new GaError(503, "資料讀取失敗，請稍後重試");
  return respond({
    data: ((res.data as Row[]) || []).map((r) => ({ id: r.id, employee_code: r.employee_code, employee_name: r.employee_name, position: r.employee_position || null, is_active: r.is_active !== false, held_count: Number(r.held_count) || 0, has_open_handover: !!r.has_open_handover })),
  });
}

/** 接手人／新人候選：在職員工，姓名或員編搜尋。 */
async function receivers(url: URL) {
  const q = (url.searchParams.get("q") || "").trim();
  const exclude = (url.searchParams.get("exclude") || "").trim();
  if (!q) return respond({ data: [] });
  let query = (adminClient() as any).from("store_employees").select("id,employee_code,employee_name,position,current_position,is_active").eq("is_active", true).or(orIlike(["employee_name", "employee_code"], q)).order("employee_name").limit(20);
  if (exclude && isUuid(exclude)) query = query.neq("id", exclude);
  const rows = ((await must(query)) as Row[]) || [];
  return respond({ data: rows.map((r) => ({ id: r.id, employee_code: r.employee_code, employee_name: r.employee_name, position: r.current_position || r.position || null })) });
}

async function create(ctx: Context, request: NextRequest) {
  const b = await body(request);
  const employeeId = typeof b.employee_id === "string" ? b.employee_id.trim() : "";
  const receiverId = typeof b.receiver_employee_id === "string" && b.receiver_employee_id.trim() ? b.receiver_employee_id.trim() : null;
  if (!isUuid(employeeId)) throw new GaError(400, "請選擇要交接設備的人員");
  if (receiverId && !isUuid(receiverId)) throw new GaError(400, "接手人格式錯誤");
  const reason = typeof b.reason_kind === "string" && b.reason_kind ? b.reason_kind : "RESIGNATION";
  if (!(CUSTODY_REASONS as readonly string[]).includes(reason)) throw new GaError(400, "交接原因不正確");
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if (note.length > 500) throw new GaError(400, "備註最多 500 字");
  const r = await rpc(ctx, "ga_ws_custody_handover_create", { p_employee_id: employeeId, p_receiver_employee_id: receiverId, p_reason_kind: reason, p_note: note || null });
  return respond({ data: r.data }, 201);
}

async function one(ctx: Context, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "交接單 id 格式錯誤");
  const admin = adminClient() as any;
  const o = (await must(admin.from("ga_custody_handovers").select(HANDOVER_COLUMNS + ",signature,department_id").eq("id", rawId).maybeSingle())) as Row | null;
  if (!o) throw new GaError(404, "找不到交接單");
  const [items, events, holding] = await Promise.all([
    must(admin.from("ga_custody_handover_items").select("id,equipment_id,asset_code,property_no,name,brand,model,serial_number,use_department_name,location_name,sort_order,note").eq("order_id", rawId).order("sort_order")),
    must(admin.from("ga_handover_events").select("id,event_type,actor_name,note,metadata,created_at").eq("order_kind", "CUSTODY").eq("order_id", rawId).order("created_at").order("id")),
    must(admin.from("ga_custody_holdings").select("id,holding_no,status").eq("source_handover_id", rawId).maybeSingle()),
  ]);
  return respond({ data: { ...decorate(ctx, o), items: items || [], events: events || [], holding: holding || null } });
}

async function update(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "交接單 id 格式錯誤");
  const b = await body(request);
  const receiverId = typeof b.receiver_employee_id === "string" && b.receiver_employee_id.trim() ? b.receiver_employee_id.trim() : null;
  if (receiverId && !isUuid(receiverId)) throw new GaError(400, "接手人格式錯誤");
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if (note.length > 500) throw new GaError(400, "備註最多 500 字");
  const itemNotes = Array.isArray(b.item_notes) ? b.item_notes.map((x: any) => ({ item_id: String(x?.item_id || ""), note: typeof x?.note === "string" ? x.note : "" })) : null;
  if (itemNotes && itemNotes.some((x) => !isUuid(x.item_id) || x.note.length > 300)) throw new GaError(400, "設備註記格式錯誤（每筆最多 300 字）");
  const r = await rpc(ctx, "ga_ws_custody_handover_update", { p_id: rawId, p_receiver_employee_id: receiverId, p_note: note || null, p_item_notes: itemNotes });
  return respond({ data: r.data });
}

async function signOrder(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "交接單 id 格式錯誤");
  const b = await body(request);
  const v = validateCustodySign(b.method, b.signature);
  if (!v.ok) throw new GaError(400, v.message);
  const r = await rpc(ctx, "ga_ws_custody_handover_sign", { p_id: rawId, p_method: v.method, p_signature: v.signature });
  return respond({ data: r.data });
}

async function close(_ctx: Context, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "交接單 id 格式錯誤");
  const r = await rpc(_ctx, "ga_ws_custody_handover_close", { p_id: rawId });
  return respond({ data: r.data });
}

async function cancel(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "交接單 id 格式錯誤");
  const b = await body(request);
  if (typeof b.reason !== "string" || !b.reason.trim()) throw new GaError(400, "取消交接單請寫明原因");
  const r = await rpc(ctx, "ga_ws_custody_handover_cancel", { p_id: rawId, p_reason: b.reason });
  return respond({ data: r.data });
}

// --------------------------------------------------------------------------- 總務暫管清單
async function holdingList(ctx: Context, url: URL) {
  const p = url.searchParams;
  const { page, pageSize, from, to } = parsePaging(p, { pageSize: 20, max: 100 });
  const status = (p.get("status") || "HOLDING").trim();
  if (status !== "all" && !(HOLDING_STATUSES as readonly string[]).includes(status)) throw new GaError(400, "狀態參數錯誤");
  const q = (p.get("q") || "").trim();
  let query = (adminClient() as any).from("ga_custody_holdings").select(HOLDING_COLUMNS, { count: "exact" });
  if (status !== "all") query = query.eq("status", status);
  if (q) query = query.or(orIlike(["holding_no", "origin_employee_name", "origin_employee_code", "origin_department_name"], q));
  const res = await query.order("created_at", { ascending: false }).order("id").range(from, to);
  if (res.error) throw new GaError(503, "資料讀取失敗，請稍後重試");
  const ids = (res.data || []).map((r: Row) => r.id);
  const counts = new Map<string, number>();
  if (ids.length) {
    const items = ((await must((adminClient() as any).from("ga_custody_holding_items").select("holding_id").in("holding_id", ids))) as Row[]) || [];
    for (const i of items) counts.set(i.holding_id, (counts.get(i.holding_id) || 0) + 1);
  }
  const total = res.count || 0;
  return respond({
    data: (res.data || []).map((r: Row) => ({ ...r, status_label: (HOLDING_STATUS_LABEL as Record<string, string>)[r.status] || r.status, item_count: counts.get(r.id) || 0, ...holdingAbilities(r as { status: string }, { manage: manage(ctx) }) })),
    total,
    meta: pagingMeta(page, pageSize, total),
  });
}

async function holdingOne(ctx: Context, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "暫管清單 id 格式錯誤");
  const admin = adminClient() as any;
  const h = (await must(admin.from("ga_custody_holdings").select(HOLDING_COLUMNS).eq("id", rawId).maybeSingle())) as Row | null;
  if (!h) throw new GaError(404, "找不到暫管清單");
  const [items, events] = await Promise.all([
    must(admin.from("ga_custody_holding_items").select("id,equipment_id,asset_code,property_no,name,brand,model,serial_number,use_department_name,location_name,sort_order,note,result,result_note,released_at").eq("holding_id", rawId).order("sort_order")),
    must(admin.from("ga_handover_events").select("id,event_type,actor_name,note,metadata,created_at").eq("order_kind", "HOLDING").eq("order_id", rawId).order("created_at").order("id")),
  ]);
  return respond({ data: { ...h, status_label: (HOLDING_STATUS_LABEL as Record<string, string>)[h.status] || h.status, ...holdingAbilities(h as { status: string }, { manage: manage(ctx) }), items: items || [], events: events || [] } });
}

async function holdingTransfer(ctx: Context, request: NextRequest, rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "暫管清單 id 格式錯誤");
  const b = await body(request);
  const receiverId = typeof b.receiver_employee_id === "string" ? b.receiver_employee_id.trim() : "";
  if (!isUuid(receiverId)) throw new GaError(400, "請選擇接手的新人");
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if (note.length > 500) throw new GaError(400, "備註最多 500 字");
  const r = await rpc(ctx, "ga_ws_custody_holding_transfer", { p_holding_id: rawId, p_receiver_employee_id: receiverId, p_note: note || null });
  return respond({ data: r.data });
}

// --------------------------------------------------------------------------- 人資提醒（人員異動／離職畫面）
/** 依員編列出該員保管中的設備與進行中的交接單；只讀、不擋作業。需要「查看保管設備」（人資）或交接管理權限。 */
export async function custodyReminderApi(ctx: Context, request: NextRequest) {
  if (request.method !== "GET") throw new GaError(405, "不支援的操作");
  if (!dbCan(ctx.permissions, GA.custodyView, GA.handoverManage)) throw new GaError(403, "沒有查看保管設備的權限");
  const code = (new URL(request.url).searchParams.get("employeeCode") || "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{1,20}$/.test(code)) return respond({ data: { employee: null, items: [], total: 0, open_handover: null } });
  const admin = adminClient() as any;
  const emps = ((await must(admin.from("store_employees").select("id,employee_code,employee_name,is_active").eq("employee_code", code))) as Row[]) || [];
  if (!emps.length) return respond({ data: { employee: null, items: [], total: 0, open_handover: null } });
  // 同員編若有多筆員工：只取一位代表（在職優先），件數與清單都只算這一位，不把兩個人的設備加在一起。
  const emp = emps.slice().sort((a, b) => Number(b.is_active !== false) - Number(a.is_active !== false))[0];
  const ids = [emp.id];
  const itemsRes = await HELD(admin.from("ga_equipment").select("id,name,asset_code,property_no,brand,model,use_department_id,inventory_location_id,custodian_employee_id", { count: "exact" }).in("custodian_employee_id", ids)).order("asset_code").limit(200);
  if (itemsRes.error) throw new GaError(503, "資料讀取失敗，請稍後重試");
  const items = (itemsRes.data as Row[]) || [];
  const total = Number(itemsRes.count) || items.length;
  const open = ((await must(admin.from("ga_custody_handovers").select("id,handover_no,status,signed_at,created_at").in("employee_id", ids).eq("status", "OPEN").limit(1))) as Row[]) || [];
  // 交接單明細只給有交接管理權限的人點開；人資只看到「有進行中的交接單」這個事實。
  return respond({ data: { employee: { id: emp.id, employee_code: emp.employee_code, employee_name: emp.employee_name }, items, total, open_handover: open[0] ? { handover_no: open[0].handover_no, signed: !!open[0].signed_at, id: manage(ctx) ? open[0].id : null } : null, can_open: manage(ctx) } });
}
