// 第二批 F 組 工單維修金額與轉請款 API（/api/workspace/general-affairs/work-order-costs/**）。
// 讀寫全走資料庫函式 ga_ws_wo_fee_*／ga_ws_wo_cost_*／ga_ws_wo_claimable_list／ga_ws_wo_payment_*（SECURITY DEFINER、has_permission 語意、鎖列、同交易、只增不改的費用事件）。
// 權限（資料庫語意）：看金額與廠商＝work_order_cost.view 或 manage；填金額＝work_order_cost.manage；轉請款＝看金額＋purchase_payment.manage。
//   門市、督導、只有工單更新者一律 403（金額與廠商由資料庫函式連鍵都不送；本檔不另做遮蔽，因為這個 API 整個就是金額 API）。
// 共通：非 GET 檢查 Origin（runGa）、未登入 401、轉請款建立帶 idempotency_key。
import { NextRequest } from "next/server";
import { isUuid } from "./rules";
import {
  validateCostSetPayload, validateFeePayload, validatePaymentCreatePayload, workOrderCostAbilities, workOrderCostErrorMessage,
} from "./work-order-cost-rules";
import { GaError, body, respond, rpc, validated, type Context } from "./server";

const abilitiesOf = (ctx: Context) => workOrderCostAbilities(ctx.permissions);
function needView(ctx: Context) {
  const ab = abilitiesOf(ctx);
  if (!ab.canView) throw new GaError(403, "沒有查看工單維修金額的權限（需要「看工單維修金額」權限）");
  return ab;
}
function needManage(ctx: Context) {
  const ab = abilitiesOf(ctx);
  if (!ab.canManage) throw new GaError(403, "沒有填寫工單維修金額的權限（需要「填寫工單維修金額」權限）");
  return ab;
}
function needClaim(ctx: Context) {
  const ab = abilitiesOf(ctx);
  if (!ab.canClaim) throw new GaError(403, `沒有把工單費用轉成請款單的權限（需要${ab.claimMissing.join("與")}權限）`);
  return ab;
}
const idOf = (v: string | undefined, what = "工單") => { if (!isUuid(v)) throw new GaError(400, `${what} id 格式錯誤`); return v as string; };
const keyOf = (raw: unknown) => {
  const k = String(raw ?? "").trim();
  if (!k || k.length > 64) throw new GaError(400, "缺少防重複識別碼（idempotency_key），請重新整理畫面後再送出");
  return k;
};
/** 資料庫回 ok:false 時帶 code 與 message：補一句下一步提示後再丟出。 */
async function call(ctx: Context, name: string, args: Record<string, unknown>) {
  try {
    return await rpc(ctx, name, args);
  } catch (e) {
    if (e instanceof GaError) {
      const code = String((e.extra as any)?.code ?? "");
      throw new GaError(e.status, workOrderCostErrorMessage(code, e.message), e.extra);
    }
    throw e;
  }
}

export async function workOrderCostsApi(ctx: Context, request: NextRequest, rest: string[]) {
  const m = request.method;
  const [a, b, c] = rest;
  if (a === "claimable" && !b) {
    if (m !== "GET") throw new GaError(405, "不支援的操作");
    return claimable(ctx, new URL(request.url));
  }
  if (a === "payment-preview" && !b) {
    if (m !== "POST") throw new GaError(405, "不支援的操作");
    return preview(ctx, request);
  }
  if (a === "payment-create" && !b) {
    if (m !== "POST") throw new GaError(405, "不支援的操作");
    return createPayment(ctx, request);
  }
  const wo = idOf(a);
  if (!b) {
    if (m === "GET") return feeList(ctx, wo);
    throw new GaError(405, "不支援的操作");
  }
  if (b === "fees") {
    if (!c && m === "POST") return feeSave(ctx, request, wo, "fee_save");
    if (c && m === "DELETE") return feeDelete(ctx, wo, idOf(c, "費用"));
    throw new GaError(405, "不支援的操作");
  }
  if (b === "backfill" && m === "POST") return feeSave(ctx, request, wo, "cost_backfill");
  if (b === "cost" && m === "POST") return costSet(ctx, request, wo);
  throw new GaError(404, "找不到這個功能");
}

async function feeList(ctx: Context, wo: string) {
  const ab = needView(ctx);
  const r = await call(ctx, "ga_ws_wo_fee_list", { p_wo: wo });
  return respond({ data: r.data, abilities: ab });
}

async function feeSave(ctx: Context, request: NextRequest, wo: string, fn: "fee_save" | "cost_backfill") {
  needManage(ctx);
  const b = await body(request);
  const payload = validated(() => validateFeePayload(b));
  const r = await call(ctx, fn === "fee_save" ? "ga_ws_wo_fee_save" : "ga_ws_wo_cost_backfill", { p_wo: wo, p_payload: payload });
  return respond({ data: r.data, fee_id: (r as any).fee_id ?? null }, r.status === 201 ? 201 : 200);
}

async function feeDelete(ctx: Context, wo: string, fee: string) {
  needManage(ctx);
  const r = await call(ctx, "ga_ws_wo_fee_delete", { p_wo: wo, p_fee: fee });
  return respond({ data: r.data });
}

async function costSet(ctx: Context, request: NextRequest, wo: string) {
  needManage(ctx);
  const b = await body(request);
  const payload = validated(() => validateCostSetPayload(b));
  const r = await call(ctx, "ga_ws_wo_cost_set", { p_wo: wo, p_payload: payload });
  return respond({ data: r.data });
}

/** 可轉請款的工單費用（已完成、非舊工單、有實際金額、尚未被請款單占用）。 */
async function claimable(ctx: Context, url: URL) {
  const ab = needClaim(ctx);
  const filters: Record<string, string> = {};
  for (const [param, key] of [["vendorId", "vendor_id"], ["storeId", "store_id"]] as const) {
    const v = (url.searchParams.get(param) || "").trim();
    if (v) { if (!isUuid(v)) throw new GaError(400, "篩選條件格式錯誤"); filters[key] = v; }
  }
  const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  if (q) filters.q = q;
  const r = await call(ctx, "ga_ws_wo_claimable_list", { p_filters: filters });
  return respond({ data: r.data?.rows ?? [], legacy_locked_count: r.data?.legacy_locked_count ?? 0, cost_missing_count: r.data?.cost_missing_count ?? 0, abilities: ab });
}

/** 選好的費用依「廠商＋買受人」自動分組預覽（沿用水電的拆單做法）。 */
async function preview(ctx: Context, request: NextRequest) {
  needClaim(ctx);
  const b = await body(request);
  const ids = Array.isArray(b.fee_ids) ? b.fee_ids.map((x: unknown) => String(x ?? "").trim()) : [];
  if (!ids.length) throw new GaError(400, "請至少選擇一筆工單費用");
  if (ids.length > 200) throw new GaError(400, "一次最多 200 筆費用");
  if (ids.some((x: string) => !isUuid(x))) throw new GaError(400, "工單費用識別碼格式錯誤");
  const r = await call(ctx, "ga_ws_wo_payment_preview", { p_fee_ids: ids });
  return respond({ data: r.data });
}

/** 每組（廠商＋買受人）建立一張草稿請款單，一個交易全成功或全失敗。 */
async function createPayment(ctx: Context, request: NextRequest) {
  needClaim(ctx);
  const b = await body(request);
  const key = keyOf(b.idempotency_key);
  const payload = validated(() => validatePaymentCreatePayload(b));
  const r = await call(ctx, "ga_ws_wo_payment_create", { p_payload: payload, p_key: key });
  return respond({ data: r.data, replay: !!(r as any).replay }, r.status === 201 ? 201 : 200);
}
