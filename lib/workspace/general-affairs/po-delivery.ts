// 採購直送門市／部門確認收貨 API（/api/workspace/general-affairs/po-delivery/**）。
// 全走資料庫函式（ga_ws_po_confirm*，SECURITY DEFINER，用登入者身分判斷）。這裡負責：入口開關、輸入白名單驗證（400）、回傳不含金額與廠商。
// 身分（資料庫判斷）：確認收貨與回報異常＝該門市名單內的店長（督導、區經理不行）或部門主管／收貨人；代確認與放行異常＝採購評估管理；
//   看全部待確認＝採購評估檢視或管理。店長與部門確認人另需「進入總務服務中心」入口開關（總務權限者不受影響）。
import { NextRequest } from "next/server";
import { dbCan, GA } from "./access";
import {
  STORE_SIDE_FORBIDDEN_KEYS, validateConfirmPayload, validateListFilters, validateProxyPayload, validateReceiversPayload, validateReceivePreviewPayload, validateReleasePayload, validateReportPayload,
} from "./po-delivery-rules";
import { PR } from "./requests";
import { isUuid } from "./rules";
import { GaError, body, respond, rpc, validated, type Context } from "./server";

const isGaStaff = (ctx: Context) => dbCan(ctx.permissions, PR.view, PR.manage);
const hasSwitch = (ctx: Context) => ctx.has(GA.serviceAccess);

/** 入口：總務（採購評估檢視或管理）或有「進入總務服務中心」開關者。 */
function requireEntry(ctx: Context) {
  if (isGaStaff(ctx) || hasSwitch(ctx)) return;
  throw new GaError(403, "沒有進入總務服務中心的權限，請洽總務開通");
}
function requireManage(ctx: Context) {
  if (!dbCan(ctx.permissions, PR.manage)) throw new GaError(403, "只有採購評估管理權限的總務可以處理這件事");
}
/** 確認收貨與回報異常：除了資料庫判斷的身分，還要入口開關（總務也可以，因為代確認與放行有自己的入口；店長與部門確認人沒開關就看不到）。 */
function requireSwitch(ctx: Context) {
  if (!hasSwitch(ctx)) throw new GaError(403, "沒有進入總務服務中心的權限，請洽總務開通");
}

/** 防呆：店長端回傳不得帶金額與廠商（資料庫已不給，這裡再保險一次）。 */
function strip<T>(value: T): T {
  if (Array.isArray(value)) return value.map(strip) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if ((STORE_SIDE_FORBIDDEN_KEYS as readonly string[]).includes(k)) continue;
      out[k] = strip(v);
    }
    return out as T;
  }
  return value;
}

export async function poDeliveryApi(ctx: Context, request: NextRequest, rest: string[]) {
  const m = request.method;
  const [a, b, c] = rest;
  if (!a) {
    if (m === "GET") return list(ctx, new URL(request.url));
  }
  if (a === "home" && !b && m === "GET") return home(ctx);
  if (a === "is-confirmer" && !b && m === "GET") return isConfirmer(ctx);
  if (a === "units" && !b && m === "GET") return units(ctx);
  if (a === "user-options" && !b && m === "GET") return userOptions(ctx, new URL(request.url));
  if (a === "units" && b && c === "confirmers" && m === "GET") return confirmers(ctx, b);
  if (a === "units" && b && c === "receivers" && m === "PUT") return setReceivers(ctx, request, b);
  if (a === "confirm" && !b && m === "POST") return confirm(ctx, request);
  if (a === "proxy" && !b && m === "POST") return proxy(ctx, request);
  if (a === "receive-preview" && !b && m === "POST") return receivePreview(ctx, request);
  if (a === "pay-unconfirmed" && !b && m === "GET") return payUnconfirmed(ctx, new URL(request.url));
  if (a && isUuid(a) && b === "report" && !c && m === "POST") return report(ctx, request, a);
  if (a && isUuid(a) && b === "release" && !c && m === "POST") return release(ctx, request, a);
  throw new GaError(404, "找不到這個功能");
}

async function list(ctx: Context, url: URL) {
  requireEntry(ctx);
  const f = validated(() => validateListFilters(url.searchParams));
  const r = await rpc(ctx, "ga_ws_po_confirm_list", { p_filters: f });
  return respond({ data: strip(r.data) });
}

async function home(ctx: Context) {
  requireEntry(ctx);
  const r = await rpc(ctx, "ga_ws_home_receive_count", {});
  // 店長端待收貨需要入口開關；沒開關的人不給（總務的代確認／異常計數不受影響）。
  const d = { ...(r.data || {}) } as Record<string, unknown>;
  if (!hasSwitch(ctx)) d.store_receive = { count: 0, top: [] };
  return respond({ data: strip(d) });
}

async function isConfirmer(ctx: Context) {
  const { data, error } = await (ctx.auth as any).rpc("ga_ws_po_is_confirmer");
  if (error) throw new GaError(503, "資料讀取失敗，請稍後重試");
  return respond({ data: { confirmer: !!data && hasSwitch(ctx) } });
}

async function units(ctx: Context) {
  requireEntry(ctx);
  const r = await rpc(ctx, "ga_ws_po_units", {});
  return respond({ data: r.data });
}

async function userOptions(ctx: Context, url: URL) {
  requireEntry(ctx);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 40);
  const r = await rpc(ctx, "ga_ws_po_user_options", { p_q: q });
  return respond({ data: r.data });
}

async function confirmers(ctx: Context, unitId: string) {
  requireEntry(ctx);
  if (!isUuid(unitId)) throw new GaError(400, "部門格式錯誤");
  const r = await rpc(ctx, "ga_ws_po_dept_confirmers", { p_unit: unitId });
  return respond({ data: r.data });
}

async function setReceivers(ctx: Context, request: NextRequest, unitId: string) {
  requireEntry(ctx);
  if (!isUuid(unitId)) throw new GaError(400, "部門格式錯誤");
  const raw = await body(request);
  const v = validated(() => validateReceiversPayload(raw));
  const r = await rpc(ctx, "ga_ws_dept_receivers_set", { p_unit: unitId, p_user_ids: v.user_ids });
  return respond({ data: r.data });
}

async function confirm(ctx: Context, request: NextRequest) {
  requireSwitch(ctx);
  const raw = await body(request);
  const v = validated(() => validateConfirmPayload(raw));
  const r = await rpc(ctx, "ga_ws_po_confirm", { p_ids: v.ids, p_note: v.note });
  return respond({ data: r.data });
}

async function proxy(ctx: Context, request: NextRequest) {
  requireManage(ctx);
  const raw = await body(request);
  const v = validated(() => validateProxyPayload(raw));
  const r = await rpc(ctx, "ga_ws_po_confirm_proxy", { p_ids: v.ids, p_reason: v.reason });
  return respond({ data: r.data });
}

async function receivePreview(ctx: Context, request: NextRequest) {
  if (!dbCan(ctx.permissions, PR.manage)) throw new GaError(403, "沒有登錄到貨的權限");
  const raw = await body(request);
  const v = validated(() => validateReceivePreviewPayload(raw));
  const r = await rpc(ctx, "ga_ws_po_receive_preview", { p_po_id: v.po_id, p_received_date: v.received_date, p_lines: v.lines });
  return respond({ data: r.data });
}

async function payUnconfirmed(ctx: Context, url: URL) {
  const pr = (url.searchParams.get("requestId") || "").trim();
  if (!isUuid(pr)) throw new GaError(400, "請款單格式錯誤");
  const r = await rpc(ctx, "ga_pay_po_unconfirmed", { p_pr: pr });
  return respond({ data: r.data });
}

async function report(ctx: Context, request: NextRequest, id: string) {
  requireSwitch(ctx);
  const raw = await body(request);
  const v = validated(() => validateReportPayload(raw));
  const r = await rpc(ctx, "ga_ws_po_confirm_report", { p_id: id, p_text: v.text });
  return respond({ data: strip(r.data) });
}

async function release(ctx: Context, request: NextRequest, id: string) {
  requireManage(ctx);
  const raw = await body(request);
  const v = validated(() => validateReleasePayload(raw));
  const r = await rpc(ctx, "ga_ws_po_confirm_release", { p_id: id, p_action: v.action, p_note: v.note });
  return respond({ data: r.data });
}
