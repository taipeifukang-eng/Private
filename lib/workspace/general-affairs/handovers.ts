// 店長交接單 API（/api/workspace/general-affairs/handovers/**）。
// 流程：總務建單（門市、交出店長、接收店長，帶出設備清單快照）→ 兩位店長各自逐項點收並電子簽名 → 雙方簽完由總務結案。
// 讀取：伺服端用 service_role 查，再依規則過濾（總務看全部；店長只看自己是交出或接收的單）；寫入：全部走資料庫函式 ga_ws_handover_*（同一交易寫歷程）。
import { NextRequest } from "next/server";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { handoverAbilities, handoverSignUrl, HANDOVER_STATUS_LABEL, HANDOVER_STATUSES, pendingCheckCount, validateChecks, validateHandoverCreate, validateSignature } from "./handover-rules";
import { isUuid, orIlike, pagingMeta, parsePaging } from "./rules";
import { GaError, body, must, respond, rpc, type Context } from "./server";

type Row = Record<string, any>;
const ORDER_COLUMNS =
  "id,handover_no,store_id,out_user_id,out_name,in_user_id,in_name,status,note,out_signed_at,in_signed_at,closed_by_name,closed_at,closed_note,canceled_by_name,canceled_at,canceled_reason,created_by_name,created_at,updated_at";

const manage = (ctx: Context) => dbCan(ctx.permissions, GA.handoverManage);
const sign = (ctx: Context) => dbCan(ctx.permissions, GA.handoverSign);
/** 看全部交接單：管理或唯讀；只有 sign 的店長只看自己的單。 */
const readAll = (ctx: Context) => dbCan(ctx.permissions, GA.handoverManage, GA.handoverView);

export async function handoversApi(ctx: Context, request: NextRequest, rest: string[]) {
  const [id, action] = rest;
  const m = request.method;
  if (!id && m === "GET") return list(ctx, new URL(request.url));
  if (!id && m === "POST") return create(ctx, request);
  if (id === "options" && !action && m === "GET") return options(ctx, new URL(request.url));
  if (id === "people" && !action && m === "GET") return people(ctx, new URL(request.url));
  if (id && !action && m === "GET") return one(ctx, id);
  if (id && action === "check" && m === "POST") return check(ctx, request, id);
  if (id && action === "sign" && m === "POST") return signOrder(ctx, request, id);
  if (id && action === "close" && m === "POST") return close(ctx, request, id);
  if (id && action === "cancel" && m === "POST") return cancel(ctx, request, id);
  throw new GaError(404, "找不到這個功能");
}

function requireAccess(ctx: Context) {
  if (!readAll(ctx) && !sign(ctx)) throw new GaError(403, "沒有店長交接單的查看權限");
}

async function storeNames(ids: string[]) {
  const uniq = Array.from(new Set(ids.filter(Boolean)));
  if (!uniq.length) return new Map<string, string>();
  const rows = ((await must((adminClient() as any).from("stores").select("id,store_code,store_name,short_name").in("id", uniq))) as Row[]) || [];
  return new Map(rows.map((s) => [s.id as string, `${s.store_code} ${s.short_name || s.store_name}`]));
}

function decorate(ctx: Context, o: Row, stores: Map<string, string>) {
  return { ...o, store_name: stores.get(o.store_id) || null, status_label: (HANDOVER_STATUS_LABEL as Record<string, string>)[o.status] || o.status, ...handoverAbilities(o as any, { userId: ctx.user.id, manage: manage(ctx), sign: sign(ctx), read: readAll(ctx) }) };
}

async function list(ctx: Context, url: URL) {
  requireAccess(ctx);
  const p = url.searchParams;
  const { page, pageSize, from, to } = parsePaging(p, { pageSize: 20, max: 100 });
  const view = (p.get("view") || "all").trim();
  if (!["all", "todo", "closed"].includes(view)) throw new GaError(400, "檢視參數錯誤");
  const status = (p.get("status") || "").trim();
  if (status && !(HANDOVER_STATUSES as readonly string[]).includes(status)) throw new GaError(400, "狀態參數錯誤");
  const q = (p.get("q") || "").trim();
  const canManage = manage(ctx);
  const build = (head = false) => {
    let query = (adminClient() as any).from("ga_handover_orders").select(ORDER_COLUMNS, head ? { count: "exact", head: true } : { count: "exact" });
    // 店長（沒有總務權限）只看得到自己是交出或接收店長的單。
    if (!readAll(ctx)) query = query.or(`out_user_id.eq.${ctx.user.id},in_user_id.eq.${ctx.user.id}`);
    return query;
  };
  let query = build();
  if (view === "todo") query = query.in("status", ["PENDING_SIGN", "WAITING_CLOSE"]);
  else if (view === "closed") query = query.in("status", ["CLOSED", "CANCELED"]);
  if (status) query = query.eq("status", status);
  if (q) query = query.or(orIlike(["handover_no", "out_name", "in_name"], q));
  const res = await query.order("created_at", { ascending: false }).order("id").range(from, to);
  if (res.error) throw new GaError(503, "資料讀取失敗，請稍後重試");
  const rows = (res.data || []) as Row[];
  const stores = await storeNames(rows.map((r) => r.store_id));
  const open = await build(true).in("status", ["PENDING_SIGN", "WAITING_CLOSE"]);
  const total = res.count || 0;
  return respond({
    data: rows.map((r) => decorate(ctx, r, stores)),
    total,
    meta: pagingMeta(page, pageSize, total),
    openCount: open.count || 0,
    permissions: { create: canManage, sign: sign(ctx) },
  });
}

async function one(ctx: Context, rawId: string) {
  requireAccess(ctx);
  if (!isUuid(rawId)) throw new GaError(400, "交接單 id 格式錯誤");
  const admin = adminClient() as any;
  const o = (await must(admin.from("ga_handover_orders").select(ORDER_COLUMNS + ",out_signature,in_signature").eq("id", rawId).maybeSingle())) as Row | null;
  // 不是自己的單一律說找不到（不洩漏單存在與否）。
  if (!o || (!readAll(ctx) && o.out_user_id !== ctx.user.id && o.in_user_id !== ctx.user.id)) throw new GaError(404, "找不到交接單，或不是您可以查看的交接單");
  const [stores, items, events] = await Promise.all([
    storeNames([o.store_id]),
    must(admin.from("ga_handover_items").select("id,equipment_id,asset_code,property_no,name,brand,model,serial_number,equipment_status,sort_order,out_status,out_note,out_checked_at,in_status,in_note,in_checked_at").eq("order_id", rawId).order("sort_order")),
    must(admin.from("ga_handover_events").select("id,event_type,actor_name,note,metadata,created_at").eq("order_kind", "STORE").eq("order_id", rawId).order("created_at").order("id")),
  ]);
  const row = decorate(ctx, o, stores);
  let signUrl: string | null = null;
  let signUrlError: string | null = null;
  try {
    signUrl = handoverSignUrl(rawId);
  } catch (e) {
    signUrlError = e instanceof Error ? e.message : "QR 網址設定有問題";
  }
  // 簽名圖與簽名網址只給單上兩位店長與總務（manage）；只有 view 的人（例如人資主管）只拿到「已簽／未簽」布林與簽名時間，不回傳簽名圖與 sign_url。
  const seeSecrets = manage(ctx) || !!row.party;
  const { out_signature, in_signature, ...rest } = row as Row;
  return respond({
    data: {
      ...rest,
      out_signed: !!o.out_signed_at,
      in_signed: !!o.in_signed_at,
      ...(seeSecrets ? { out_signature: out_signature ?? null, in_signature: in_signature ?? null } : {}),
      items: items || [],
      events: events || [],
      sign_url: seeSecrets ? signUrl : null,
      sign_url_error: seeSecrets ? signUrlError : null,
      pending: row.party ? pendingCheckCount((items || []) as any[], row.party) : 0,
    },
  });
}

async function options(ctx: Context, url: URL) {
  if (!manage(ctx)) throw new GaError(403, "沒有建立交接單的權限");
  const storeId = (url.searchParams.get("storeId") || "").trim();
  const admin = adminClient() as any;
  const stores = ((await must(admin.from("stores").select("id,store_code,store_name,short_name,is_franchise").eq("is_active", true).order("store_code"))) as Row[]) || [];
  let managers: Row[] = [];
  if (storeId) {
    if (!isUuid(storeId)) throw new GaError(400, "門市 id 格式錯誤");
    const sm = ((await must(admin.from("store_managers").select("user_id,is_primary").eq("store_id", storeId).eq("role_type", "store_manager"))) as Row[]) || [];
    const ids = sm.map((r) => r.user_id as string);
    const profs = ids.length ? (((await must(admin.from("profiles").select("id,full_name,email").in("id", ids))) as Row[]) || []) : [];
    managers = profs.map((p) => ({ user_id: p.id, name: (p.full_name || "").trim() || p.email, email: p.email, is_primary: !!sm.find((r) => r.user_id === p.id)?.is_primary }));
  }
  return respond({ stores: stores.map((s) => ({ id: s.id, label: `${s.store_code} ${s.short_name || s.store_name}` })), managers });
}

/** 接收店長候選：任何有帳號的人，用姓名或 Email 搜尋（新店長可能還沒登記在該店名單上）。 */
async function people(ctx: Context, url: URL) {
  if (!manage(ctx)) throw new GaError(403, "沒有建立交接單的權限");
  const q = (url.searchParams.get("q") || "").trim();
  if (q.length < 1) return respond({ data: [] });
  const rows = ((await must((adminClient() as any).from("profiles").select("id,full_name,email").or(orIlike(["full_name", "email", "employee_code"], q)).order("full_name").limit(20))) as Row[]) || [];
  return respond({ data: rows.map((p) => ({ user_id: p.id, name: (p.full_name || "").trim() || p.email, email: p.email })) });
}

async function create(ctx: Context, request: NextRequest) {
  if (!manage(ctx)) throw new GaError(403, "沒有建立交接單的權限");
  const v = validateHandoverCreate(await body(request));
  if (!v.ok) throw new GaError(400, v.message);
  const r = await rpc(ctx, "ga_ws_handover_create", { p_store_id: v.value.store_id, p_out_user_id: v.value.out_user_id, p_in_user_id: v.value.in_user_id, p_note: v.value.note });
  return respond({ data: r.data }, 201);
}

async function loadOrder(rawId: string) {
  if (!isUuid(rawId)) throw new GaError(400, "交接單 id 格式錯誤");
  const o = (await must((adminClient() as any).from("ga_handover_orders").select("id,status,out_user_id,in_user_id,out_signed_at,in_signed_at").eq("id", rawId).maybeSingle())) as Row | null;
  if (!o) throw new GaError(404, "找不到交接單");
  return o;
}

async function check(ctx: Context, request: NextRequest, rawId: string) {
  const o = await loadOrder(rawId);
  const ab = handoverAbilities(o as any, { userId: ctx.user.id, manage: manage(ctx), sign: sign(ctx), read: readAll(ctx) });
  if (!ab.canCheck) throw new GaError(ab.party ? 409 : 403, ab.signProblem || "目前不能點收", ab.party ? { code: "STALE" } : {});
  const v = validateChecks((await body(request)).checks);
  if (!v.ok) throw new GaError(400, v.message);
  const r = await rpc(ctx, "ga_ws_handover_check", { p_order_id: rawId, p_checks: v.value });
  return respond({ data: r.data });
}

async function signOrder(ctx: Context, request: NextRequest, rawId: string) {
  const o = await loadOrder(rawId);
  const ab = handoverAbilities(o as any, { userId: ctx.user.id, manage: manage(ctx), sign: sign(ctx), read: readAll(ctx) });
  if (!ab.canSign) throw new GaError(ab.party ? 409 : 403, ab.signProblem || "目前不能簽名", ab.party ? { code: "STALE" } : {});
  const signature = (await body(request)).signature;
  const problem = validateSignature(signature);
  if (problem) throw new GaError(400, problem);
  const r = await rpc(ctx, "ga_ws_handover_sign", { p_order_id: rawId, p_signature: signature });
  return respond({ data: r.data });
}

async function close(ctx: Context, request: NextRequest, rawId: string) {
  if (!manage(ctx)) throw new GaError(403, "沒有結案交接單的權限");
  if (!isUuid(rawId)) throw new GaError(400, "交接單 id 格式錯誤");
  const b = await body(request);
  const r = await rpc(ctx, "ga_ws_handover_close", { p_order_id: rawId, p_note: typeof b.note === "string" ? b.note : null });
  return respond({ data: r.data });
}

async function cancel(ctx: Context, request: NextRequest, rawId: string) {
  if (!manage(ctx)) throw new GaError(403, "沒有取消交接單的權限");
  if (!isUuid(rawId)) throw new GaError(400, "交接單 id 格式錯誤");
  const b = await body(request);
  if (typeof b.reason !== "string" || !b.reason.trim()) throw new GaError(400, "取消交接單請寫明原因");
  const r = await rpc(ctx, "ga_ws_handover_cancel", { p_order_id: rawId, p_reason: b.reason });
  return respond({ data: r.data });
}
