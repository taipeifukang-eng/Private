// 第 4.5 批 請款單 API（/api/workspace/general-affairs/payment-requests/** 與 payment-settings）。
// 讀寫全走資料庫函式 ga_ws_pay_request_*／ga_ws_pay_export／ga_ws_pay_settings_*（SECURITY DEFINER、has_permission 語意、鎖列、版本檢查、不可改刪的操作紀錄）。
// 權限（資料庫語意，profiles.role = admin 不放行）：清單、詳情、候選進貨、匯出、設定讀取＝請款檢視或管理；建立、修改草稿、送出、退回、標已付款、作廢、備註、重抓帳號、設定修改＝請款管理。
//   沒有核准流程、沒有 approve／pay 權限碼（P3、P4）；申請人可自己標已付款，每個動作都寫入操作紀錄（誰、何時）。
//   廠商統編與銀行帳號屬帳務機密：沒有廠商檢視／管理權限者回空（資料庫函式遮蔽，本檔再以 maskRequest 做第二道保險）。
// 共通：非 GET 檢查 Origin（runGa）、未登入 401、建立與動作帶 idempotency_key、修改與動作帶 expected_updated_at（缺少 400、不符 409 STALE）、無 DELETE。
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import {
  buildUtilityExportCsv, maskUtilityRequest, parseCandidateParams, parseSourceParam, utilityExportFileName, utilityPaymentAbilities, validateUtilityCreatePayload, validateUtilityUpdatePayload,
} from "./utility-payment-rules";
import {
  buildExportCsv, exportFileName, isPrAction, maskRequest, parseExportStatuses, parseRequestFilters, validateActionPayload, validateCreatePayload, validateExpenseCategoryPayload, validatePrepayCreatePayload, validatePrepaySettlePayload, validateSettings, validateUpdatePayload,
  MONTH_RE, PR_STATUS_LABELS, validateBatchSendFinancePayload, type BatchSendFinanceResult, type BatchSkip, type PrStatus,
} from "./payment-request-rules";
import { validatePrintFieldsPayload } from "./payment-print-rules";
import { CANCEL_AUTO_PAY_ACTION, validateCancelAutoPayPayload } from "./auto-pay-rules";
import { validateUtilityBatchPayload } from "./utility-buyer-rules";
import { isUuid, pagingMeta, parsePaging } from "./rules";
import { UTILITY_BILL_MANAGE_LABEL } from "./utility-bill-rules";
import { parseExpectedUpdatedAt } from "./vendor-rules";
import { buyerTaxBlocked, buyerTaxChecksumMessage, buyerTaxChecksumOk } from "./buyer-company-rules";
import { maskWorkOrderRequest, workOrderCostAbilities } from "./work-order-cost-rules";
import { GaError, body, respond, rpc, validated, type Context } from "./server";

// G46：請款能力加上水電話費請款的判斷（建立與送出需請款管理＋水電話網費管理；明細需水電檢視），欄位是原本能力的超集合。
// 第二批 F 組：woCost＝看得到工單維修金額（工單請款單的明細只給有這個權限者，資料庫函式已遮蔽，這裡再保險一次）。
const abilitiesOf = (ctx: Context) => ({ ...utilityPaymentAbilities(ctx.permissions), woCost: workOrderCostAbilities(ctx.permissions).canView });
const shape = (row: any, ab: ReturnType<typeof abilitiesOf>, viewerId?: string | null) => maskWorkOrderRequest(maskUtilityRequest(maskRequest(row, ab.vendorVisible, viewerId), ab.billsVisible), ab.woCost);
function needView(ctx: Context, what = "查看請款單") {
  const ab = abilitiesOf(ctx);
  if (!ab.canView) throw new GaError(403, `沒有${what}的權限（需要請款檢視或管理權限）`);
  return ab;
}
/** 建立、修改草稿、送出水電話費請款單：請款管理加水電話網費管理，缺一不可（資料庫函式與觸發器再檢查一次）。 */
function needUtilityManage(ctx: Context, what: string) {
  const ab = needManage(ctx, what);
  if (!ab.billManage) throw new GaError(403, `沒有${what}的權限（需要${UTILITY_BILL_MANAGE_LABEL}權限）`);
  return ab;
}
function needManage(ctx: Context, what: string) {
  const ab = abilitiesOf(ctx);
  if (!ab.canManage) throw new GaError(403, `沒有${what}的權限（需要請款管理權限）`);
  return ab;
}
const idOf = (v: string | undefined) => {
  if (!isUuid(v)) throw new GaError(400, "請款單 id 格式錯誤");
  return v as string;
};
const keyOf = (raw: unknown) => {
  const k = String(raw ?? "").trim();
  if (!k || k.length > 64) throw new GaError(400, "缺少防重複識別碼（idempotency_key），請重新整理畫面後再送出");
  return k;
};

export async function paymentRequestsApi(ctx: Context, request: NextRequest, rest: string[]) {
  const m = request.method;
  const [a, b] = rest;
  if (!a) {
    if (m === "GET") return list(ctx, new URL(request.url));
    if (m === "POST") return create(ctx, request);
    throw new GaError(405, "不支援的操作");
  }
  if (a === "prepay") {
    // G1 預付款：POST /prepay 建立；GET /prepay/:poId 採購單的預付摘要
    if (!b && m === "POST") return createPrepay(ctx, request);
    if (b && m === "GET") return prepayOverview(ctx, b);
    throw new GaError(405, "不支援的操作");
  }
  if (a === "usage-units" && !b) {
    // 使用單位選項（門市含已閉店者並標已閉店＋總部部門；宿舍資料結構預留、不出現）。
    if (m !== "GET") throw new GaError(405, "不支援的操作");
    needView(ctx, "查看使用單位");
    const r = await rpc(ctx, "ga_ws_pay_usage_units", {});
    return respond({ data: r.data ?? { stores: [], departments: [] } });
  }
  if (a === "expense-categories") return expenseCategories(ctx, request, b, rest[2]);
  if (a === "utility-batch" && !b) {
    // 拆單：依帳單買受人一次建立多張水電請款單（一個交易，全成功或全失敗）。
    if (m !== "POST") throw new GaError(405, "不支援的操作");
    return createUtilityBatch(ctx, request);
  }
  if (a === "utility-candidates" && !b) {
    if (m !== "GET") throw new GaError(405, "不支援的操作");
    return utilityCandidates(ctx, new URL(request.url));
  }
  if (a === "candidates" && !b) {
    if (m !== "GET") throw new GaError(405, "不支援的操作");
    return candidates(ctx, new URL(request.url));
  }
  if (a === "batch-send-finance" && !b) {
    // 批次送財會：勾選多張待送簽請款單一次推進到已送財會；逐張套用單張「送財會」的同一個資料庫動作，各自原子、失敗的略過。
    if (m !== "POST") throw new GaError(405, "不支援的操作");
    return batchSendFinance(ctx, request);
  }
  if (a === "export" && !b) {
    if (m !== "GET") throw new GaError(405, "不支援的操作");
    return exportCsv(ctx, new URL(request.url));
  }
  const id = idOf(a);
  if (!b) {
    if (m === "GET") return detail(ctx, id);
    if (m === "PATCH") return update(ctx, request, id);
    throw new GaError(405, "不支援的操作（請款單不能刪除，請用「作廢」）");
  }
  if (b === "actions" && m === "POST") return action(ctx, request, id);
  if (b === "print-fields" && (m === "PATCH" || m === "PUT")) return printFields(ctx, request, id);
  if (b === "prepay-refund" && m === "POST") return prepayRefund(ctx, request, id);
  throw new GaError(404, "找不到這個功能");
}

async function list(ctx: Context, url: URL) {
  const ab = needView(ctx);
  const filters = validated(() => parseRequestFilters(url.searchParams));
  const { page, pageSize } = parsePaging(url.searchParams, { pageSize: 20, max: 100 });
  const r = await rpc(ctx, "ga_ws_pay_request_list", { p_filters: filters, p_page: page, p_page_size: pageSize });
  const d = r.data || {};
  const total = Number(d.total) || 0;
  return respond({
    data: ((d.rows as any[]) || []).map((row) => shape(row, ab, ctx.user.id)),
    total, meta: pagingMeta(page, pageSize, total), summary: d.summary ?? {}, global: r.global ?? {}, permissions: { ...ab, wo: workOrderCostAbilities(ctx.permissions) }, // 第二批 F 組：工單維修費請款的權限旗標
  });
}

async function detail(ctx: Context, id: string) {
  const ab = needView(ctx);
  const r = await rpc(ctx, "ga_ws_pay_request_get", { p_id: id });
  // 紙本列印補充資料（建立人部門、門市簡稱、帳單備註）：專用函式還沒套用的環境讀不到就當沒有，列印頁會退回只用請款單上的欄位。
  const extra = await rpc(ctx, "ga_ws_pay_request_print_extra", { p_id: id }).then((x) => x.data ?? null).catch(() => null);
  return respond({ data: shape(r.data || {}, ab, ctx.user.id), buyer: r.buyer ?? {}, print_extra: extra, permissions: { ...ab, canManage: ab.canManage && r.can_manage !== false, wo: workOrderCostAbilities(ctx.permissions) } });
}

/** 可請款的進貨與尚可請款額（建立頁挑選用）。需請款檢視，並需採購評估檢視（資料庫 PO_VIEW_REQUIRED）。 */
async function candidates(ctx: Context, url: URL) {
  const ab = needView(ctx, "查看可請款進貨");
  const p = url.searchParams;
  const { page, pageSize } = parsePaging(p, { pageSize: 20, max: 100 });
  const filters: Record<string, unknown> = { only_claimable: true };
  for (const [param, key] of [["vendorId", "vendor_id"], ["poId", "po_id"]] as const) {
    const v = (p.get(param) || "").trim();
    if (v) {
      if (!isUuid(v)) throw new GaError(400, "篩選條件格式錯誤");
      filters[key] = v;
    }
  }
  const q = (p.get("q") || "").trim().slice(0, 100);
  if (q) filters.search = q;
  const r = await rpc(ctx, "ga_ws_pay_receipt_candidates", { p_filters: filters, p_page: page, p_page_size: pageSize });
  const d = r.data || {};
  const total = Number(d.total) || 0;
  return respond({ data: d.rows ?? [], total, meta: pagingMeta(page, pageSize, total), permissions: ab });
}

/** 水電話費請款單的候選：沒指定繳費單位＝各單位該月張數與可請款金額；指定單位＝該單位該月全部帳單，每張標可請款或不可請款原因。需請款檢視，帳單明細另需水電檢視（資料庫判斷）。 */
async function utilityCandidates(ctx: Context, url: URL) {
  const ab = needView(ctx, "查看可請款帳單");
  const filters = validated(() => parseCandidateParams(url.searchParams));
  const r = await rpc(ctx, "ga_ws_pay_ub_candidates", { p_filters: filters });
  return respond({ data: r.data ?? {}, permissions: ab });
}

/** 依買受人拆單建立水電請款單：請款管理＋水電管理；帶 idempotency_key；買受人依帳單決定（不接受 buyer_company_id）。一組時等同單張建立；回 {count, requests, groups}。 */
async function createUtilityBatch(ctx: Context, request: NextRequest) {
  const ab = needUtilityManage(ctx, "建立水電話費請款單");
  const b = await body(request);
  const { idempotency_key, ...raw } = b;
  const payload = validated(() => validateUtilityBatchPayload(raw));
  const r = await rpc(ctx, "ga_ws_pay_ub_create_batch", { p_payload: payload, p_key: keyOf(idempotency_key) });
  const d = r.data || {};
  return respond({ data: { count: d.count ?? 0, requests: ((d.requests as any[]) || []).map((row) => shape(row, ab, ctx.user.id)), groups: d.groups ?? [] }, replay: !!r.replay }, r.status === 201 ? 201 : 200);
}

async function create(ctx: Context, request: NextRequest) {
  const b = await body(request);
  const { idempotency_key, source: rawSource, ...raw } = b;
  const source = String(rawSource ?? "PURCHASE").trim().toUpperCase();
  if (source !== "PURCHASE" && source !== "UTILITY") throw new GaError(400, "來源只能是採購（PURCHASE）或水電話費（UTILITY）");
  if (source === "UTILITY") {
    const ab = needUtilityManage(ctx, "建立水電話費請款單");
    const payload = validated(() => validateUtilityCreatePayload(raw));
    const r = await rpc(ctx, "ga_ws_pay_ub_create", { p_payload: payload, p_key: keyOf(idempotency_key) });
    return respond({ data: shape(r.data, ab, ctx.user.id), replay: !!r.replay }, r.status === 201 ? 201 : 200);
  }
  const ab = needManage(ctx, "建立請款單");
  const payload = validated(() => validateCreatePayload(raw));
  const r = await rpc(ctx, "ga_ws_pay_request_create", { p_payload: payload, p_key: keyOf(idempotency_key) });
  return respond({ data: shape(r.data, ab, ctx.user.id), replay: !!r.replay }, r.status === 201 ? 201 : 200);
}

async function update(ctx: Context, request: NextRequest, id: string) {
  const b = await body(request);
  const { expected_updated_at, ...raw } = b;
  // 水電話費請款單的修改欄位（bill_ids、refresh、auto_mark_paid）與採購的 lines 不能混用；資料庫依請款單來源分流，來源不符回 SOURCE_MISMATCH。
  const utilityKeys = ["bill_ids", "refresh", "auto_mark_paid", "dims"].filter((k) => k in raw);
  if (utilityKeys.length && "lines" in raw) throw new GaError(400, "不能同時修改採購明細（lines）與水電帳單（bill_ids）");
  const ab = utilityKeys.length ? needUtilityManage(ctx, "修改水電話費請款單") : needManage(ctx, "修改請款單");
  const expected = validated(() => parseExpectedUpdatedAt(expected_updated_at));
  const payload = validated(() => (utilityKeys.length ? validateUtilityUpdatePayload(raw) : validateUpdatePayload(raw)));
  const r = await rpc(ctx, "ga_ws_pay_request_update", { p_id: id, p_payload: payload, p_expected_updated_at: expected });
  return respond({ data: shape(r.data, ab, ctx.user.id) });
}

/** 儲存請款單的列印欄位（申請部門、申請人、檢附單據、申請事由）：需請款管理；除了已作廢，任何狀態都能改，不動金額與版本時間。 */
async function printFields(ctx: Context, request: NextRequest, id: string) {
  const ab = needManage(ctx, "修改請款單列印欄位");
  const raw = await body(request);
  const payload = validated(() => validatePrintFieldsPayload(raw));
  const r = await rpc(ctx, "ga_ws_pay_request_print_fields_set", { p_id: id, p_payload: payload });
  return respond({ data: shape(r.data, ab, ctx.user.id), changed: r.changed ?? [] });
}

async function action(ctx: Context, request: NextRequest, id: string) {
  const ab = needManage(ctx, "操作請款單");
  const b = await body(request);
  const { action: act, expected_updated_at, idempotency_key, ...raw } = b;
  const name = String(act ?? "").trim().toLowerCase();
  // 取消自動付款（只限系統自動標記的已付款單）：原因必填；是不是自動標記的單由資料庫判斷。
  if (name === CANCEL_AUTO_PAY_ACTION) {
    const { reason } = validated(() => validateCancelAutoPayPayload(raw));
    const expectedAt = validated(() => parseExpectedUpdatedAt(expected_updated_at));
    const c = await rpc(ctx, "ga_ws_pay_request_cancel_auto_pay", { p_id: id, p_reason: reason, p_key: keyOf(idempotency_key), p_expected_updated_at: expectedAt });
    return respond({ data: shape(c.data, ab, ctx.user.id), replay: !!c.replay });
  }
  if (!isPrAction(name)) throw new GaError(400, "不支援的操作（submit、send_finance、return、resubmit、mark_paid、void、note、refresh_bank、set_dimensions、cancel_auto_pay）");
  // 狀態相關的必填原因（作廢）由資料庫判斷；這裡只驗格式與長度。void 沒填原因時交給資料庫依當時狀態決定。
  const payload = validated(() => validateActionPayload(name, null, raw));
  const expected = validated(() => parseExpectedUpdatedAt(expected_updated_at));
  const r = await rpc(ctx, "ga_ws_pay_request_action", { p_id: id, p_action: name, p_payload: payload, p_key: keyOf(idempotency_key), p_expected_updated_at: expected });
  return respond({ data: shape(r.data, ab, ctx.user.id), replay: !!r.replay });
}

/**
 * 批次送財會：權限與單張「送財會」完全相同（請款管理）；上限 200 張（rules 驗證）。
 * 每張各自呼叫 ga_ws_pay_request_action(send_finance)（狀態檢查、鎖列、版本檢查、事件紀錄、副作用都在資料庫函式內，每張自身原子）；
 * 版本衝突（STALE）、狀態不符（BAD_TRANSITION）或任何單張失敗只略過該張並回報原因，其餘照做，不整批回滾。
 * 防重複識別碼：每張由「批次識別碼＋請款單 id」雜湊產生，同一批重送只會處理一次（資料庫回 replay）。小併發處理，超過時間預算的單標為略過請再按一次。
 */
const BATCH_CONCURRENCY = 5;
const BATCH_BUDGET_MS = 45_000;
async function batchSendFinance(ctx: Context, request: NextRequest) {
  const ab = needManage(ctx, "批次送財會");
  const b = await body(request);
  const { items } = validated(() => validateBatchSendFinancePayload(b));
  const batchKey = String(b.idempotency_key ?? "").trim();
  if (!batchKey || batchKey.length > 64) throw new GaError(400, "缺少防重複識別碼（idempotency_key），請重新整理畫面後再送出");
  const started = Date.now();
  const results: Array<{ ok: true; row: any } | { ok: false; skip: BatchSkip }> = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      const it = items[i];
      const remaining = BATCH_BUDGET_MS - (Date.now() - started);
      const timeoutSkip = (): BatchSkip => ({ id: it.id, status: 503, code: "BATCH_TIMEOUT", reason: "這批一次處理的時間不夠，這張可能還沒處理完，請重新整理確認狀態後再按一次" });
      if (remaining <= 0) { results[i] = { ok: false, skip: timeoutSkip() }; continue; }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const key = "bsf-" + createHash("sha256").update(`${batchKey}:${it.id}`).digest("hex").slice(0, 40);
        // 單張呼叫也受時間預算限制：卡住的呼叫不會拖到超過函式執行上限（重送時防重複識別碼會擋掉已處理的）。
        const TIMED_OUT = Symbol("timeout");
        const r: any = await Promise.race([
          rpc(ctx, "ga_ws_pay_request_action", { p_id: it.id, p_action: "send_finance", p_payload: {}, p_key: key, p_expected_updated_at: it.expected_updated_at }),
          new Promise((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), remaining); }),
        ]);
        if (r === TIMED_OUT) { results[i] = { ok: false, skip: timeoutSkip() }; continue; }
        results[i] = { ok: true, row: shape(r.data, ab, ctx.user.id) };
      } catch (e) {
        const ge = e instanceof GaError ? e : null;
        const status = ge?.status ?? (e as any)?.status ?? 500;
        const code = ge && typeof ge.extra?.code === "string" ? (ge.extra.code as string) : status === 409 ? "CONFLICT" : null;
        let reason = Number(status) >= 500 ? "系統忙碌或發生錯誤，這張沒有處理，請稍後再試" : e instanceof Error && e.message ? e.message : "處理失敗";
        if (code === "STALE") {
          // 版本不符時多看一眼目前狀態：已經不是待送簽（例如別人剛送財會）就講清楚，不要只說「被修改」。
          try {
            const cur = await rpc(ctx, "ga_ws_pay_request_get", { p_id: it.id });
            const st = String(cur.data?.status ?? "");
            if (st && st !== "PENDING_SIGN") reason = `這張目前是「${PR_STATUS_LABELS[st as PrStatus] ?? st}」，不是待送簽，已略過`;
          } catch { /* 讀不到就沿用原本的版本衝突說明 */ }
        }
        results[i] = { ok: false, skip: { id: it.id, status: Number(status) || 500, code, reason } };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, items.length) }, worker));
  const out: BatchSendFinanceResult = { requested: items.length, succeeded: [], skipped: [] };
  for (const r of results) {
    if (r.ok) out.succeeded.push({ id: r.row.id, pr_no: r.row.pr_no ?? null, status: r.row.status, updated_at: r.row.updated_at ?? null });
    else out.skipped.push(r.skip);
  }
  return respond({ data: out });
}

/**
 * 費用類別管理（請款設定的「費用類別」分頁）：GET 列表（請款檢視／管理）；POST 新增或修改（有 id 是修改；系統預設只能改名與停用）；
 * POST :id/active { is_active } 啟用或停用；POST :id/delete 刪除（系統預設與已被請款明細使用的不能刪，用停用）。需請款管理權限。
 */
async function expenseCategories(ctx: Context, request: NextRequest, a: string | undefined, b: string | undefined) {
  const m = request.method;
  if (!a) {
    if (m === "GET") {
      const ab = needView(ctx, "查看費用類別");
      const r = await rpc(ctx, "ga_ws_expense_category_list", {});
      return respond({ data: r.data ?? [], permissions: { ...ab, canEdit: ab.canManage && r.can_edit !== false } });
    }
    if (m === "POST") {
      needManage(ctx, "調整費用類別");
      const raw = await body(request);
      const payload = validated(() => validateExpenseCategoryPayload(raw));
      const r = await rpc(ctx, "ga_ws_expense_category_save", { p_payload: payload });
      return respond({ data: r.data ?? [], id: r.id ?? null }, 200);
    }
    throw new GaError(405, "不支援的操作");
  }
  if (!isUuid(a)) throw new GaError(400, "費用類別 id 格式錯誤");
  if (b === "active" && m === "POST") {
    needManage(ctx, "調整費用類別");
    const raw = await body(request);
    if (typeof raw.is_active !== "boolean") throw new GaError(400, "請指定要啟用或停用（is_active）");
    const r = await rpc(ctx, "ga_ws_expense_category_set_active", { p_id: a, p_active: raw.is_active });
    return respond({ data: r.data ?? [] });
  }
  if (b === "delete" && m === "POST") {
    needManage(ctx, "刪除費用類別");
    const r = await rpc(ctx, "ga_ws_expense_category_delete", { p_id: a });
    return respond({ data: r.data ?? [] });
  }
  throw new GaError(b ? 404 : 405, b ? "找不到這個功能" : "不支援的操作（已被使用的類別不能刪除，請用「停用」）");
}

/** G1 建立預付請款單：採購單已下訂（ORDERED／PARTIALLY_RECEIVED）才能開；金額是含稅額；需請款管理＋採購評估檢視（資料庫判斷）。 */
async function createPrepay(ctx: Context, request: NextRequest) {
  const ab = needManage(ctx, "建立預付款請款單");
  const b = await body(request);
  const { idempotency_key, ...raw } = b;
  const payload = validated(() => validatePrepayCreatePayload(raw));
  const r = await rpc(ctx, "ga_ws_pay_prepay_create", { p_payload: payload, p_key: keyOf(idempotency_key) });
  return respond({ data: shape(r.data, ab, ctx.user.id), replay: !!r.replay }, r.status === 201 ? 201 : 200);
}

/** G1 登記退款或轉抵：已付款的預付單，金額不超過餘額、原因必填；帶 expected_updated_at 與 idempotency_key。 */
async function prepayRefund(ctx: Context, request: NextRequest, id: string) {
  const ab = needManage(ctx, "登記預付款退款");
  const b = await body(request);
  const expected = validated(() => parseExpectedUpdatedAt(b.expected_updated_at));
  const p = validated(() => validatePrepaySettlePayload(b));
  const r = await rpc(ctx, "ga_ws_pay_prepay_settle", { p_id: id, p_amount: p.amount, p_reason: p.reason, p_key: keyOf(b.idempotency_key), p_expected_updated_at: expected });
  return respond({ data: shape(r.data, ab, ctx.user.id), replay: !!r.replay });
}

/** G1 採購單的預付摘要（已預付、已核銷、退款、餘額、逾期天數、各預付單）；沒有預付單時 prepay 為 null。需請款檢視與採購評估檢視。 */
async function prepayOverview(ctx: Context, poId: string) {
  const ab = needView(ctx, "查看預付款");
  if (!isUuid(poId)) throw new GaError(400, "採購單 id 格式錯誤");
  const r = await rpc(ctx, "ga_ws_pay_prepay_overview", { p_po_id: poId });
  return respond({ data: r.data?.prepay ?? null, permissions: { ...ab, canManage: ab.canManage && r.data?.can_manage !== false } });
}

const EXPORT_MAX_ROWS = 5000;
/** 對帳匯出：vendor_id（可省略）、month=YYYY-MM（必填，以請款單建立日的台北月份）；狀態預設只含已送出與已付款，includeDraft=1、includeVoid=1 加入草稿與已作廢，status 指定單一狀態時只匯出該狀態。UTF-8 含 BOM，上限 5000 筆（資料庫對每個狀態各自判斷，多個狀態合併後 API 再套一次總上限，超過回 400）。 */
async function exportCsv(ctx: Context, url: URL) {
  needView(ctx, "匯出對帳資料");
  const p = url.searchParams;
  const month = (p.get("month") || "").trim();
  if (!month) throw new GaError(400, "請選擇要匯出的月份（YYYY-MM）");
  if (!MONTH_RE.test(month)) throw new GaError(400, "月份格式要是 YYYY-MM");
  const filters: Record<string, unknown> = { month };
  const vendor = (p.get("vendorId") || p.get("vendor_id") || "").trim();
  if (vendor) {
    if (!isUuid(vendor)) throw new GaError(400, "廠商篩選格式錯誤");
    filters.vendor_id = vendor;
  }
  const source = validated(() => parseSourceParam(p.get("source")));
  const statuses = validated(() => parseExportStatuses(p));
  // G1／G4／G11：extended=1（畫面的匯出按鈕帶）才追加類型、付款對象、抬頭、信用卡末四碼、平台欄位；沒帶時欄位與順序完全不動。
  const extended = ["1", "true"].includes((p.get("extended") || "").trim());
  // 資料庫匯出函式一次只收一個狀態：每個狀態各呼叫一次，再依建立時間與單號合併（同一張請款單只在同一個狀態裡，明細順序不變）。
  const rows: any[] = [];
  let secret = false;
  for (const st of statuses) {
    const r = await rpc(ctx, "ga_ws_pay_export", { p_filters: { ...filters, status: st, ...(source === "UTILITY" ? { source } : {}), ...(extended ? { extended: "1" } : {}) } });
    const d = r.data || {};
    rows.push(...((d.rows as any[]) || []));
    secret = secret || !!d.include_vendor_secret;
  }
  // 資料庫的 5000 筆上限是每次呼叫各自計算；多個狀態合併後再套一次總上限。
  if (rows.length > EXPORT_MAX_ROWS) throw new GaError(400, `符合條件的明細有 ${rows.length} 筆，超過一次匯出的上限 ${EXPORT_MAX_ROWS.toLocaleString("en-US")} 筆，請縮小範圍（例如指定廠商或狀態）`);
  if (statuses.length > 1) rows.sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)) || String(x.pr_no).localeCompare(String(y.pr_no)));
  // 水電話費請款單的對帳欄位與採購不同（門市、費用類型、電號／水號／用戶號碼…），分開匯出；未指定來源時維持原本的採購對帳。
  const utility = source === "UTILITY";
  const csv = utility ? buildUtilityExportCsv(rows, secret) : buildExportCsv(rows, secret, extended);
  return new Response(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(utility ? utilityExportFileName(month) : exportFileName(month))}`,
      "Cache-Control": "no-store",
      "X-Export-Rows": String(rows.length),
    },
  });
}

// ---------------------------------------------------------------- payment-settings
export async function paymentSettingsApi(ctx: Context, request: NextRequest, rest: string[]) {
  if (rest.length) throw new GaError(404, "找不到這個功能");
  const m = request.method;
  if (m === "GET") {
    const ab = needView(ctx, "查看請款設定");
    const r = await rpc(ctx, "ga_ws_pay_settings_get", {});
    const s = r.data || {};
    return respond({ data: s, permissions: ab });
  }
  if (m === "PUT") {
    needManage(ctx, "調整請款設定");
    const b = await body(request);
    const { expected_updated_at, ...raw } = b;
    const expected = validated(() => parseExpectedUpdatedAt(expected_updated_at));
    const values = validated(() => validateSettings(raw));
    // 統編官方查核：預設買受人統編檢查碼錯誤時擋下，但只在統編有變動時（既有資料不改統編照常儲存）。
    const nextTax = typeof values.buyer_tax_id === "string" ? values.buyer_tax_id : "";
    if (nextTax && !buyerTaxChecksumOk(nextTax)) {
      const cur = await rpc(ctx, "ga_ws_pay_settings_get", {});
      // 與現值比對要用同一套正規化（全形、空白），不然格式不同會被誤判成「有變動」。
      if (buyerTaxBlocked(nextTax, cur.data?.buyer_tax_id)) throw new GaError(400, buyerTaxChecksumMessage(nextTax), { code: "TAX_CHECKSUM_INVALID" });
    }
    const r = await rpc(ctx, "ga_ws_pay_settings_set", { p_values: values, p_expected_updated_at: expected });
    return respond({ data: r.data });
  }
  throw new GaError(405, "不支援的操作");
}
