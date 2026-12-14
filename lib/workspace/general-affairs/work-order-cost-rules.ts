// 第一期第二批 F 組：工單維修金額與轉請款的規則（純函式，無資料庫相依；API、Vue 頁面與單元測試共用）。
// 內容：金額權限、保固內外三態、含稅別換算、金額驗證、超報價原因、保固內預設 0、可請款判斷、依廠商＋買受人分組、急迫程度身分限制、預計完工日逾期、請款燈號、伺服端金額遮蔽。
// 與資料庫對齊：ga_wo_warranty_state、ga_wo_cost_state、ga_wo_claim_block_reason、ga_wo_fee_save_core、ga_ws_wo_schedule_set（遷移 20261209110000_ga_p1f_work_order_cost.sql）。
// 規則：金額一律整數新台幣；未稅＋稅額＝總額；只有已完成（門市確認或強制結案）、非舊工單、有實際金額的費用可以請款；門市看不到金額與廠商（連鍵都不存在）。

// ---------------------------------------------------------------- 權限
export const WOC = {
  view: "general_affairs.work_order_cost.view",
  manage: "general_affairs.work_order_cost.manage",
  payManage: "general_affairs.purchase_payment.manage",
  woUpdate: "general_affairs.work_order.update",
  woManage: "general_affairs.work_order.manage",
} as const;
type Has = { has(code: string): boolean };

export type WorkOrderCostAbilities = {
  /** 看金額與廠商（view 或 manage） */
  canView: boolean;
  /** 填金額（manage） */
  canManage: boolean;
  /** 把工單費用轉成請款單：看金額＋請款管理 */
  canClaim: boolean;
  /** 缺什麼權限（白話） */
  claimMissing: string[];
};
export function workOrderCostAbilities(p: Has): WorkOrderCostAbilities {
  const canView = p.has(WOC.view) || p.has(WOC.manage);
  const canManage = p.has(WOC.manage);
  const pay = p.has(WOC.payManage);
  const claimMissing = [!canView && "看工單維修金額", !pay && "請款管理"].filter(Boolean) as string[];
  return { canView, canManage, canClaim: canView && pay, claimMissing };
}

// ---------------------------------------------------------------- 保固內外三態
export const WARRANTY_STATES = ["IN", "OUT", "UNKNOWN"] as const;
export type WarrantyState = (typeof WARRANTY_STATES)[number];
export const WARRANTY_LABELS: Record<WarrantyState, string> = { IN: "保固內", OUT: "保固外", UNKNOWN: "無法判斷" };
export const warrantyLabel = (s: unknown) => WARRANTY_LABELS[(WARRANTY_STATES as readonly string[]).includes(String(s)) ? (s as WarrantyState) : "UNKNOWN"];
/**
 * 以工單提出日對比設備保固到期日（只是提示）：沒有設備（舊式回報）、設備沒填保固到期日一律「無法判斷」，不可寫成已過保。
 * 保固到期日當天仍算保固內。兩個參數都是 YYYY-MM-DD（台北日期）。
 */
export function warrantyStateOf(endDate: string | null | undefined, reportedOn: string | null | undefined): WarrantyState {
  const end = String(endDate ?? "").slice(0, 10);
  const rep = String(reportedOn ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || !/^\d{4}-\d{2}-\d{2}$/.test(rep)) return "UNKNOWN";
  return end >= rep ? "IN" : "OUT";
}

// ---------------------------------------------------------------- 費用：含稅別與金額
export const FEE_KINDS = ["QUOTE", "ACTUAL"] as const;
export type FeeKind = (typeof FEE_KINDS)[number];
export const FEE_KIND_LABELS: Record<FeeKind, string> = { QUOTE: "報價", ACTUAL: "實際金額" };
export const TAX_MODES = ["INCLUDED", "EXCLUDED", "EXEMPT"] as const;
export type TaxMode = (typeof TAX_MODES)[number];
export const TAX_MODE_LABELS: Record<TaxMode, string> = { INCLUDED: "含稅", EXCLUDED: "未稅（另加稅）", EXEMPT: "免稅／不含稅額" };
export const TAX_RATE = 0.05;
export const FEE_AMOUNT_MAX = 999_999_999;
export const FEE_ITEM_MAX = 100;
export const FEE_NOTE_MAX = 200;
export const REASON_MAX = 200;

export type FeeAmounts = { amount_untaxed: number; tax_amount: number; amount_total: number };
/** 含稅別換算：含稅＝輸入是總額（未稅四捨五入、稅額＝總額－未稅）；未稅＝輸入是未稅（稅額四捨五入）；免稅＝稅額 0。 */
export function splitFeeAmount(amount: number, mode: TaxMode, rate = TAX_RATE): FeeAmounts {
  const a = Math.round(Number(amount));
  if (!Number.isFinite(a) || a < 0) return { amount_untaxed: 0, tax_amount: 0, amount_total: 0 };
  if (mode === "EXEMPT") return { amount_untaxed: a, tax_amount: 0, amount_total: a };
  if (mode === "EXCLUDED") {
    const tax = Math.round(a * rate);
    return { amount_untaxed: a, tax_amount: tax, amount_total: a + tax };
  }
  const untaxed = Math.round(a / (1 + rate));
  return { amount_untaxed: untaxed, tax_amount: a - untaxed, amount_total: a };
}

export class WoCostInputError extends Error {}
const bad = (m: string): never => { throw new WoCostInputError(m); };
const text = (v: unknown, max: number, label: string): string | undefined => {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  if (!s) return undefined;
  if (s.length > max) bad(`${label}不可超過 ${max} 字`);
  return s;
};
const isUuid = (v: unknown) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const intAmount = (v: unknown, label: string, required: boolean): number => {
  if (v === undefined || v === null || v === "") { if (required) bad(`請填寫${label}`); return 0; }
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n)) bad(`${label}必須是數字`);
  if (n < 0 || n !== Math.trunc(n)) bad(`${label}必須是 0 或正整數（新台幣，不含小數）`);
  if (n > FEE_AMOUNT_MAX) bad(`${label}太大，請確認`);
  return n;
};

export type FeePayload = { id?: string; kind?: FeeKind; vendor_id: string; item_name: string; amount_untaxed: number; tax_amount: number; note?: string; over_quote_reason?: string };
/**
 * 費用輸入驗證。兩種寫法：直接給 amount_untaxed＋tax_amount，或給 amount＋tax_mode 由這裡換算（畫面用後者）。
 * 新增要有 kind（報價／實際金額）；修改帶 id（類型不能改）。總額必須大於 0。
 */
export function validateFeePayload(b: Record<string, any>): FeePayload {
  const out: Partial<FeePayload> = {};
  if (b.id !== undefined && b.id !== null && String(b.id).trim() !== "") {
    if (!isUuid(String(b.id).trim())) bad("費用識別碼格式錯誤");
    out.id = String(b.id).trim();
  } else {
    const kind = String(b.kind ?? "").trim().toUpperCase();
    if (!(FEE_KINDS as readonly string[]).includes(kind)) bad("費用類型只能是報價或實際金額");
    out.kind = kind as FeeKind;
  }
  const vendor = String(b.vendor_id ?? "").trim();
  if (!vendor) bad("請選擇廠商");
  if (!isUuid(vendor)) bad("廠商識別碼格式錯誤");
  out.vendor_id = vendor;
  const item = text(b.item_name, FEE_ITEM_MAX, "項目名稱");
  if (!item) bad("請填寫項目名稱");
  out.item_name = item as string;
  let amounts: FeeAmounts;
  if (b.amount !== undefined && b.amount !== null && b.amount !== "") {
    const mode = String(b.tax_mode ?? "").trim().toUpperCase();
    if (!(TAX_MODES as readonly string[]).includes(mode)) bad("請選擇含稅別（含稅、未稅或免稅）");
    amounts = splitFeeAmount(intAmount(b.amount, "金額", true), mode as TaxMode);
  } else {
    const un = intAmount(b.amount_untaxed, "未稅金額", true);
    const tax = intAmount(b.tax_amount, "稅額", false);
    amounts = { amount_untaxed: un, tax_amount: tax, amount_total: un + tax };
  }
  if (amounts.amount_total <= 0) bad("金額必須大於 0（保固內沒有費用就不用填）");
  out.amount_untaxed = amounts.amount_untaxed;
  out.tax_amount = amounts.tax_amount;
  const note = text(b.note, FEE_NOTE_MAX, "備註");
  if (note) out.note = note;
  const over = text(b.over_quote_reason, REASON_MAX, "超過報價的原因");
  if (over) out.over_quote_reason = over;
  return out as FeePayload;
}

export type CostSetPayload = { no_cost?: boolean; over_quote_reason?: string | null; warranty_charge?: boolean; warranty_charge_reason?: string };
/** 工單費用設定：標「無對外費用」、超報價原因、保固內仍收費（勾選必須寫原因）。 */
export function validateCostSetPayload(b: Record<string, any>): CostSetPayload {
  const out: CostSetPayload = {};
  if (b.no_cost !== undefined) { if (typeof b.no_cost !== "boolean") bad("「無對外費用」格式錯誤"); out.no_cost = b.no_cost; }
  if (b.over_quote_reason !== undefined) out.over_quote_reason = b.over_quote_reason === null ? null : text(b.over_quote_reason, REASON_MAX, "超過報價的原因") ?? null;
  if (b.warranty_charge !== undefined) {
    if (typeof b.warranty_charge !== "boolean") bad("「保固內仍收費」格式錯誤");
    out.warranty_charge = b.warranty_charge;
    const r = text(b.warranty_charge_reason, REASON_MAX, "仍收費的原因");
    if (b.warranty_charge && !r) bad("保固內仍收費必須寫原因");
    if (r) out.warranty_charge_reason = r;
  }
  if (!Object.keys(out).length) bad("沒有要修改的內容");
  return out;
}

// ---------------------------------------------------------------- 超報價與保固內預設 0
/** 實際金額高於報價（報價要大於 0 才算）。 */
export const isOverQuote = (quoteTotal: number, actualTotal: number) => Number(quoteTotal) > 0 && Number(actualTotal) > Number(quoteTotal);
/** 超報價必填原因：不擋、不需核准，但沒有原因就不能存實際金額或轉請款。 */
export const overQuoteReasonMissing = (quoteTotal: number, actualTotal: number, reason: string | null | undefined) =>
  isOverQuote(quoteTotal, actualTotal) && !String(reason ?? "").trim();
export const OVER_QUOTE_HINT = "實際金額超過報價，請寫一句原因（不需要核准）";
/** 保固內：實際金額預設 0，要填非 0 必須先勾「保固內仍收費」。 */
export const warrantyBlocksActual = (state: WarrantyState | string, warrantyCharge: boolean) => state === "IN" && !warrantyCharge;
export const WARRANTY_FREE_HINT = "這張工單在保固內，實際金額預設是 0；要填金額請先勾選「保固內仍收費」並寫原因";

// ---------------------------------------------------------------- 實際金額狀態與待補金額
export const COST_STATES = ["FILLED", "NO_COST", "WARRANTY_ZERO", "UNFILLED"] as const;
export type CostState = (typeof COST_STATES)[number];
export const COST_STATE_LABELS: Record<CostState, string> = { FILLED: "已填金額", NO_COST: "無對外費用", WARRANTY_ZERO: "保固內（0 元）", UNFILLED: "待補金額" };
export const costStateLabel = (s: unknown) => COST_STATE_LABELS[(COST_STATES as readonly string[]).includes(String(s)) ? (s as CostState) : "UNFILLED"];
/** 與資料庫 ga_wo_cost_state 相同：有實際費用＞明確無對外費用＞保固內預設 0（沒勾仍收費）＞待補金額。 */
export function costStateOf(i: { actualCount: number; noCost: boolean; warrantyState: string; warrantyCharge: boolean }): CostState {
  if (i.actualCount > 0) return "FILLED";
  if (i.noCost) return "NO_COST";
  if (i.warrantyState === "IN" && !i.warrantyCharge) return "WARRANTY_ZERO";
  return "UNFILLED";
}
/** 待補金額：已完成、非舊工單、實際金額狀態是「待補金額」。 */
export const isCostMissing = (i: { status: string; claimLocked: boolean; costState: string }) => i.status === "COMPLETED" && !i.claimLocked && i.costState === "UNFILLED";

// ---------------------------------------------------------------- 轉請款：能不能請、請款燈號
export type ClaimWo = { status: string; cost_claim_locked: boolean; actual_count: number; quote_total: number; actual_total: number; over_quote_reason?: string | null };
/** 與資料庫 ga_wo_claim_block_reason 相同（NULL＝可以請款）。 */
export function claimBlockReason(w: ClaimWo): string | null {
  if (w.status !== "COMPLETED") return "工單還沒完成（門市確認完成或總務強制結案後才可轉請款）";
  if (w.cost_claim_locked) return "上線前已完成的舊工單，只能補金額供統計，不能轉請款";
  if (w.actual_count <= 0) return "還沒有實際金額";
  if (overQuoteReasonMissing(w.quote_total, w.actual_total, w.over_quote_reason)) return "實際金額超過報價，請先填一句原因";
  return null;
}
export const LEGACY_LOCK_HINT = "上線前完成，可補金額供統計，不可轉請款";

export const PAY_LIGHTS = ["NA", "NONE", "IN_REQUEST", "PARTIAL", "PAID"] as const;
export type PayLight = (typeof PAY_LIGHTS)[number];
export const PAY_LIGHT_LABELS: Record<PayLight, string> = { NA: "—", NONE: "未請款", IN_REQUEST: "已進請款單", PARTIAL: "部分請款", PAID: "已付款" };
export const PAY_LIGHT_TONES: Record<PayLight, "none" | "idle" | "warn" | "info" | "ok"> = { NA: "none", NONE: "idle", IN_REQUEST: "info", PARTIAL: "warn", PAID: "ok" };
export const payLightLabel = (s: unknown) => PAY_LIGHT_LABELS[(PAY_LIGHTS as readonly string[]).includes(String(s)) ? (s as PayLight) : "NA"];
/** 與資料庫 ga_wo_pay_light 相同：每筆費用的占用狀態（沒占用＝null、否則是占用它的請款單狀態）。 */
export function payLightOf(fees: Array<{ holdStatus: string | null }>): PayLight {
  if (!fees.length) return "NA";
  const held = fees.filter((f) => f.holdStatus);
  if (!held.length) return "NONE";
  if (held.length < fees.length) return "PARTIAL";
  const paid = held.filter((f) => f.holdStatus === "PAID").length;
  if (paid === held.length) return "PAID";
  return paid === 0 ? "IN_REQUEST" : "PARTIAL";
}

export type ClaimRow = {
  fee_id: string; wo_id: string; wo_no: string; title?: string; store_id: string; store_label?: string; store_closed?: boolean;
  vendor_id: string; vendor_name?: string | null; item_name: string; amount_untaxed: number; tax_amount: number; amount_total: number;
  buyer_company_id?: string | null;
};
/** 同廠商＋同買受人才能合併成一張請款單：依這兩個鍵分組（順序＝第一次出現的順序），回每組與合計。 */
export function groupClaimRows<T extends { vendor_id: string; buyer_company_id?: string | null; amount_total: number }>(rows: T[]): Array<{ key: string; vendor_id: string; buyer_company_id: string | null; amount_total: number; rows: T[] }> {
  const map = new Map<string, { key: string; vendor_id: string; buyer_company_id: string | null; amount_total: number; rows: T[] }>();
  for (const r of rows) {
    const buyer = r.buyer_company_id ?? null;
    const key = `${r.vendor_id}|${buyer ?? "none"}`;
    const g = map.get(key) ?? { key, vendor_id: r.vendor_id, buyer_company_id: buyer, amount_total: 0, rows: [] };
    g.rows.push(r);
    g.amount_total += Number(r.amount_total) || 0;
    map.set(key, g);
  }
  return Array.from(map.values());
}

export type PaymentCreateGroup = { vendor_id: string; buyer_company_id?: string | null; expected_pay_date?: string; notes?: string; lines: Array<{ fee_id: string; usage_unit_type?: string | null; usage_unit_id?: string | null; usage_note?: string | null; expense_category_id?: string | null }> };
/** 轉請款建立：每組要有廠商與明細；使用單位與費用類別每列必填（沒有就由資料庫帶預設：工單門市與「維修」）。 */
export function validatePaymentCreatePayload(b: Record<string, any>): { groups: PaymentCreateGroup[] } {
  const groups = Array.isArray(b.groups) ? b.groups : bad("請至少選擇一組要請款的工單費用");
  if (!groups.length) bad("請至少選擇一組要請款的工單費用");
  if (groups.length > 20) bad("一次最多 20 組（廠商＋買受人）");
  const seen = new Set<string>();
  const out: PaymentCreateGroup[] = [];
  for (const g of groups) {
    if (!g || typeof g !== "object") bad("請款組別格式錯誤");
    const vendor = String(g.vendor_id ?? "").trim();
    if (!isUuid(vendor)) bad("請款組別缺少廠商");
    const buyer = g.buyer_company_id === undefined || g.buyer_company_id === null || String(g.buyer_company_id).trim() === "" ? null : String(g.buyer_company_id).trim();
    if (buyer && !isUuid(buyer)) bad("買受人公司識別碼格式錯誤");
    const lines = Array.isArray(g.lines) ? g.lines : bad("每一組都要有工單費用明細");
    if (!lines.length) bad("每一組都要有工單費用明細");
    const outLines: PaymentCreateGroup["lines"] = [];
    for (const l of lines) {
      const fee = String(l?.fee_id ?? "").trim();
      if (!isUuid(fee)) bad("工單費用識別碼格式錯誤");
      if (seen.has(fee)) bad("同一筆費用只能選一次");
      seen.add(fee);
      const line: PaymentCreateGroup["lines"][number] = { fee_id: fee };
      for (const k of ["usage_unit_type", "usage_unit_id", "usage_note", "expense_category_id"] as const) if (l[k] !== undefined) line[k] = l[k] === "" ? null : l[k];
      outLines.push(line);
    }
    const item: PaymentCreateGroup = { vendor_id: vendor, buyer_company_id: buyer, lines: outLines };
    const pay = String(g.expected_pay_date ?? "").trim();
    if (pay) { if (!/^\d{4}-\d{2}-\d{2}$/.test(pay)) bad("預計付款日格式錯誤（YYYY-MM-DD）"); item.expected_pay_date = pay; }
    const notes = text(g.notes, 500, "備註");
    if (notes) item.notes = notes;
    out.push(item);
  }
  return { groups: out };
}

export const WORK_ORDER_SOURCE = "WORK_ORDER" as const;
export const WORK_ORDER_SOURCE_LABEL = "工單維修費";
/** 工單請款單的預設費用類別代碼（與資料庫 ga_pay_wo_apply_fees 一致）。 */
export const WORK_ORDER_DEFAULT_CATEGORY = "REPAIR";

// ---------------------------------------------------------------- 急迫程度與預計完工日
export const WO_PRIORITY_LABELS: Record<string, string> = { low: "低", normal: "一般", high: "高", urgent: "緊急" };
export const priorityLabel = (p: unknown) => WO_PRIORITY_LABELS[String(p)] ?? "一般";
export const ALL_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
/** 門市送單只能選一般／緊急；總務端（需求單管理、工單更新）四級都可以。 */
export const STORE_PRIORITIES = ["normal", "urgent"] as const;
export const allowedPriorities = (gaSide: boolean): readonly string[] => (gaSide ? ALL_PRIORITIES : STORE_PRIORITIES);
export const URGENT_REASON_HINT = "選「緊急」必須寫一句原因";
export function validatePriorityPayload(b: Record<string, any>, gaSide: boolean): { priority: string; urgent_reason?: string } {
  const priority = String(b.priority ?? "normal").trim().toLowerCase() || "normal";
  if (!(ALL_PRIORITIES as readonly string[]).includes(priority)) bad("急迫程度只能是低、一般、高或緊急");
  if (!allowedPriorities(gaSide).includes(priority)) bad("門市送單的急迫程度只能選「一般」或「緊急」");
  const reason = text(b.urgent_reason, REASON_MAX, "緊急原因");
  if (priority === "urgent" && !reason) bad(URGENT_REASON_HINT);
  return priority === "urgent" ? { priority, urgent_reason: reason } : { priority };
}
/** 總務調整急迫程度與預計完工日（兩者都可以單獨送）。 */
export function validateSchedulePayload(b: Record<string, any>): { priority?: string; urgent_reason?: string; expected_done_date?: string | null } {
  const out: { priority?: string; urgent_reason?: string; expected_done_date?: string | null } = {};
  if (b.priority !== undefined) {
    const p = String(b.priority ?? "").trim().toLowerCase();
    if (!(ALL_PRIORITIES as readonly string[]).includes(p)) bad("急迫程度只能是低、一般、高或緊急");
    out.priority = p;
    const r = text(b.urgent_reason, REASON_MAX, "緊急原因");
    if (r) out.urgent_reason = r;
  }
  if (b.expected_done_date !== undefined) {
    const d = b.expected_done_date === null ? "" : String(b.expected_done_date).trim();
    if (!d) out.expected_done_date = null;
    else {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) bad("預計完工日格式錯誤（YYYY-MM-DD）");
      out.expected_done_date = d;
    }
  }
  if (!Object.keys(out).length) bad("沒有要修改的內容");
  return out;
}
/** 逾期：有預計完工日、早於今天（台北）、且還沒完成。 */
export const isOverdue = (expected: string | null | undefined, status: string, todayTaipei: string) => !!expected && String(expected).slice(0, 10) < todayTaipei && status !== "COMPLETED";
/** 緊急置頂：緊急且還沒完成（已結案不置頂）。 */
export const isPinned = (priority: string, status: string) => priority === "urgent" && status !== "COMPLETED";
/** 與資料庫 ga_ws_wo_list 排序相同：置頂在前，其餘依提出時間新到舊。 */
export function sortWorkOrders<T extends { priority: string; status: string; reported_at: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => Number(isPinned(b.priority, b.status)) - Number(isPinned(a.priority, a.status)) || String(b.reported_at).localeCompare(String(a.reported_at)));
}

// ---------------------------------------------------------------- 伺服端遮蔽（第二道防線；資料庫函式本身已依身分整形，連鍵都不送）
/** 只有金額權限者才有的欄位鍵（工單列／詳情／列印／履歷）。 */
export const COST_ROW_KEYS = ["vendor_id", "vendor_name", "cost_state", "quote_total", "actual_total", "pay_light", "cost_claim_locked", "over_quote", "cost_missing"] as const;
export const COST_DETAIL_KEYS = ["cost"] as const;
export const COST_HISTORY_KEYS = ["actual_cost", "cumulative_cost"] as const;
/** 沒有金額權限：移除所有金額與廠商鍵。 */
export function stripCostFields<T extends Record<string, any>>(row: T, canView: boolean): T {
  if (canView || !row || typeof row !== "object") return row;
  const out: Record<string, any> = { ...row };
  for (const k of [...COST_ROW_KEYS, ...COST_DETAIL_KEYS, ...COST_HISTORY_KEYS]) delete out[k];
  return out as T;
}
/** 設備維修履歷整頁遮蔽：每列的 actual_cost 與頂層 cumulative_cost。 */
export function stripHistoryCost(data: any, canView: boolean) {
  if (canView || !data) return data;
  const rows = Array.isArray(data.rows) ? data.rows.map((r: any) => stripCostFields(r, false)) : data.rows;
  const { cumulative_cost: _c, ...rest } = data;
  return { ...rest, rows };
}
/** 時間軸事件的 metadata 不可含金額與廠商（資料庫只在費用事件表記錄金額；這裡是測試與稽核用的檢查）。 */
export const COST_METADATA_KEYS = ["amount_untaxed", "tax_amount", "amount_total", "claim_total", "vendor_id", "vendor_name", "quote_total", "actual_total"] as const;
export const metadataHasCost = (meta: unknown) => !!meta && typeof meta === "object" && COST_METADATA_KEYS.some((k) => k in (meta as Record<string, unknown>));

/** 請款單（工單維修費來源）：沒有金額權限就移除工單費用明細。 */
export function maskWorkOrderRequest<T extends Record<string, any>>(row: T, canView: boolean): T {
  if (canView || !row || row.source !== WORK_ORDER_SOURCE) return row;
  const { wo_lines: _drop, ...rest } = row as Record<string, any>;
  return { ...rest, wo_lines_masked: true } as unknown as T;
}

export const money = (n: unknown) => `NT$ ${Math.round(Number(n) || 0).toLocaleString("zh-TW")}`;

const ERROR_HINTS: Record<string, string> = {
  OVER_QUOTE_REASON_REQUIRED: OVER_QUOTE_HINT,
  WARRANTY_FREE: WARRANTY_FREE_HINT,
  URGENT_REASON_REQUIRED: URGENT_REASON_HINT,
  FEE_CLAIMED: "同一筆費用不能重複請款；要更正請先把原請款單作廢",
  FEE_LOCKED: "這筆費用在請款單內已鎖定；請先把請款單退回補件或作廢",
  FEE_CHANGED: "費用金額已被修改，請在請款單按「重新帶入」",
  WO_LEGACY_LOCKED: LEGACY_LOCK_HINT,
};
/** 資料庫錯誤代碼 -> 補一句下一步提示（沿用伺服端白話訊息）。 */
export function workOrderCostErrorMessage(code: string, message: string): string {
  const hint = ERROR_HINTS[code];
  return hint && !message.includes(hint) ? `${message || hint}` : message || hint || "操作失敗";
}
